import { existsSync, mkdirSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { stringify } from 'yaml'
import { z } from 'zod'
import { CONVERSATIONS_FOLDER, type Conversation, type DocumentLists } from '../domain/conversation.ts'
import type { SessionType } from '../domain/session.ts'
import { FileLock } from './file-lock.ts'
import { readYaml } from './settings.ts'

const HEADER = `# The conversations of this project, the last one first. asm writes this file.
# <id>.yml in this folder lists the documents of a conversation.
# To read the full text: opencode session export --standalone <id>
`

/** One entry of index.yml. */
interface IndexEntry {
  id: string
  title?: string
  synopsis?: string
  /** The ids of the issues on the board. */
  issues?: string[]
  /** The name with its flavors. */
  session_type: string
  /** The start of the first session with this conversation, in ISO 8601 format. */
  started: string
}

const indexFile: z.ZodType<IndexEntry[]> = z.array(z.object({
  id: z.string(),
  title: z.string().optional(),
  synopsis: z.string().optional(),
  issues: z.array(z.string()).optional(),
  session_type: z.string(),
  started: z.string(),
}))

const documentsFile: z.ZodType<DocumentLists> = z.object({ read: z.array(z.string()), changed: z.array(z.string()) })

/** The index of the conversations of a project, and one file with the documents of each conversation. */
export class ConversationIndex {
  readonly #folder: string

  /** `settingsFolder` is the folder that contains .asm. */
  constructor(settingsFolder: string) {
    this.#folder = join(settingsFolder, CONVERSATIONS_FOLDER)
  }

  async save(conversations: readonly Conversation[], sessionType: SessionType, start: Date): Promise<void> {
    if (conversations.length === 0) return
    mkdirSync(this.#folder, { recursive: true })
    // The text of a conversation is only on this computer, so its id has no use in git.
    writeFileSync(join(this.#folder, '.gitignore'), '*\n')
    // The agents of a squad can end at the same time.
    await new FileLock(join(this.#folder, 'index.lock')).run(() => {
      const earlier = this.#read('index.yml', indexFile) ?? []
      const entries = conversations.map((conversation) => ConversationIndex.#toEntry(conversation, sessionType, start, earlier.find(({ id }) => id === conversation.id)))
      const others = earlier.filter(({ id }) => !conversations.some((conversation) => conversation.id === id))
      this.#write('index.yml', HEADER + stringify([...entries, ...others]))
      for (const { id, documents } of conversations) this.#addDocuments(`${id}.yml`, documents)
    })
  }

  #addDocuments(name: string, { read, changed }: DocumentLists): void {
    const earlier = this.#read(name, documentsFile)
    this.#write(name, stringify({ read: ConversationIndex.#union(earlier?.read, read).sort(), changed: ConversationIndex.#union(earlier?.changed, changed).sort() }))
  }

  #read<Content>(name: string, schema: z.ZodType<Content>): Content | undefined {
    const file = join(this.#folder, name)
    return existsSync(file) ? readYaml(file, schema) : undefined
  }

  /** A reader never sees a part of the file. */
  #write(name: string, text: string): void {
    const file = join(this.#folder, name)
    writeFileSync(`${file}.new`, text)
    renameSync(`${file}.new`, file)
  }

  /** A conversation that continues keeps its start time, and its synopsis when it has no new one. */
  static #toEntry({ id, title, synopsis, issues }: Conversation, { reference }: SessionType, start: Date, earlier?: IndexEntry): IndexEntry {
    const allIssues = ConversationIndex.#union(earlier?.issues, issues)
    return {
      id,
      title: title ?? earlier?.title,
      synopsis: synopsis ?? earlier?.synopsis,
      issues: allIssues.length > 0 ? allIssues : undefined,
      session_type: reference.toString(),
      started: earlier?.started ?? start.toISOString(),
    }
  }

  static #union(first: string[] = [], second: string[] = []): string[] {
    return [...new Set([...first, ...second])]
  }
}
