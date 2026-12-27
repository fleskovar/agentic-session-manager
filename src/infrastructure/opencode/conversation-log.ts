import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { isAbsolute, join, relative, resolve } from 'node:path'
import type { Conversation } from '../../domain/conversation.ts'

const CHANGING_TOOLS = new Set(['edit', 'write', 'patch'])
const PATCHED_FILE = /^\*\*\* (?:(?:Add|Update|Delete) File|Move to): (.+)$/gm

/** OpenCode names a tool of an MCP server <server>_<tool>. */
const BOARD_TOOL = /^light-plan_/
const BOARD_COMMAND = /\blpm\s/
/** The result of these calls names the new or the selected issue. The result of other calls can name all issues of the board. */
const CREATING_TOOL = /^light-plan_(?:create_document|split_issue|insert_between|instantiate_template|copy_documents)$/
const CREATING_COMMAND = /\blpm\s+(?:new|split|insert|copy|template|task\s+start)\b/
const ISSUE_ID = /\b[a-z]\w*-\d+\b/gi

/** A tool call that OpenCode completed. */
export interface ToolCall {
  tool: string
  input: unknown
  result?: unknown
}

/** Collects the conversations of one asm session. The plugin writes the file, and the tool reads it after OpenCode ends. */
export class ConversationLog {
  readonly #file: string
  readonly #project: string
  readonly #conversations: Conversation[]

  constructor(sessionFolder: string, project: string) {
    this.#file = join(sessionFolder, 'conversations.json')
    this.#project = project
    this.#conversations = existsSync(this.#file) ? (JSON.parse(readFileSync(this.#file, 'utf8')) as Conversation[]) : []
  }

  /** `conversation` is the id of the main agent, also for a call of its sub-agent. */
  addToolCall(conversation: string, call: ToolCall): void {
    const entry = this.#find(conversation)
    const { read, changed } = entry.documents
    const list = CHANGING_TOOLS.has(call.tool) ? changed : read
    for (const path of this.#documentsOf(call)) if (!list.includes(path)) list.push(path)
    entry.issues = [...new Set([...(entry.issues ?? []), ...this.#issuesOf(call)])]
    this.#save()
  }

  /** An undefined value keeps the earlier value. */
  describe(conversation: string, title: string | undefined, synopsis: string | undefined): void {
    const entry = this.#find(conversation)
    entry.title = title ?? entry.title
    entry.synopsis = synopsis ?? entry.synopsis
    this.#save()
  }

  conversations(): readonly Conversation[] {
    return this.#conversations
  }

  #find(id: string): Conversation {
    const present = this.#conversations.find((conversation) => conversation.id === id)
    if (present) return present
    const added: Conversation = { id, documents: { read: [], changed: [] } }
    this.#conversations.push(added)
    return added
  }

  // ponytail: a file that a shell command reads or changes is not in the lists. Compare the git status to find the changes.
  #documentsOf({ tool, input }: ToolCall): string[] {
    const { path, patchText } = (typeof input === 'object' && input !== null ? input : {}) as Record<string, unknown>
    if (tool === 'patch') return [...String(patchText).matchAll(PATCHED_FILE)].map(([, file = '']) => this.#relative(file.trim()))
    const isDocument = (tool === 'read' || CHANGING_TOOLS.has(tool)) && typeof path === 'string' && !this.#isFolder(path)
    return isDocument ? [this.#relative(path)] : []
  }

  /** Each text that looks like an id, for example also UTF-8. Only the board knows which ones are issues. */
  #issuesOf({ tool, input, result }: ToolCall): string[] {
    const { command } = (typeof input === 'object' && input !== null ? input : {}) as Record<string, unknown>
    const lpmCommand = tool === 'shell' && typeof command === 'string' && BOARD_COMMAND.test(command) ? command : undefined
    if (lpmCommand === undefined && !BOARD_TOOL.test(tool)) return []
    const isCreating = lpmCommand === undefined ? CREATING_TOOL.test(tool) : CREATING_COMMAND.test(lpmCommand)
    // In JSON, the "n" of a line end would become a part of the id that follows it.
    const text = JSON.stringify([lpmCommand ?? input, isCreating ? result : undefined]).replace(/\\+[nrt]/g, ' ')
    return text.match(ISSUE_ID) ?? []
  }

  /** The tool "read" also lists folders. */
  #isFolder(path: string): boolean {
    return statSync(resolve(this.#project, path), { throwIfNoEntry: false })?.isDirectory() ?? false
  }

  #relative(path: string): string {
    const file = resolve(this.#project, path)
    const fromProject = relative(this.#project, file)
    return fromProject.startsWith('..') || isAbsolute(fromProject) ? file : fromProject
  }

  #save(): void {
    writeFileSync(this.#file, JSON.stringify(this.#conversations))
  }
}
