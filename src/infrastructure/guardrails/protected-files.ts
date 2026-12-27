import { copyFileSync, existsSync, globSync, lstatSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { dirname, join, normalize } from 'node:path'
import { z } from 'zod'
import { CONVERSATIONS_FOLDER } from '../../domain/conversation.ts'
import { ALLOW, block, checkedOptions, type GuardrailContext, type GuardrailEvent, type GuardrailResult, type Hook } from '../../domain/guardrail.ts'
import { BuiltInGuardrail } from './built-in-guardrail.ts'

interface ProtectedFilesOptions {
  files: string[]
  new_files?: 'allow' | 'delete'
}

const IGNORED_FOLDERS = new Set(['node_modules', '.git'])

/** Keeps the content that the files had at the start of the session, also when git does not have that content. */
export class ProtectedFiles extends BuiltInGuardrail {
  readonly options = z.strictObject({
    files: z.array(z.string()).min(1).describe('The files, as paths or patterns, for example `docs/**`.'),
    new_files: z.enum(['allow', 'delete']).optional().describe('What to do with a new file that matches `files`. The default is `allow`.'),
  }).describe('Restores the files that the agent must not change, and tells the agent.')
  override readonly hooks: Hook[] = ['start', 'after-tool', 'stop']

  check(event: GuardrailEvent, context: GuardrailContext): GuardrailResult {
    if (event.hook === 'start') {
      const files = matchingFiles(context)
      for (const file of files) copy(join(context.project, file), join(context.folder, file))
      context.state.files = files
      return ALLOW
    }
    const changed = restoreFiles(context)
    if (changed.length === 0) return ALLOW
    return block(`You are not permitted to change these files. The tool restored them:\n${changed.map((file) => `- ${file}`).join('\n')}\nFind a solution that does not change them.`)
  }
}

function restoreFiles(context: GuardrailContext): string[] {
  const original = context.state.files as string[]
  const changed = original.filter((file) => !hasSameContent(join(context.project, file), join(context.folder, file)))
  for (const file of changed) copy(join(context.folder, file), join(context.project, file))

  const { new_files = 'allow' } = checkedOptions<ProtectedFilesOptions>(context.options)
  const added = new_files === 'delete' ? matchingFiles(context).filter((file) => !original.includes(file)) : []
  for (const file of added) rmSync(join(context.project, file), { force: true })
  return [...changed, ...added]
}

function matchingFiles({ project, options }: GuardrailContext): string[] {
  const { files } = checkedOptions<ProtectedFilesOptions>(options)
  const exclude = (path: string) => IGNORED_FOLDERS.has(path.split('/').at(-1) ?? '')
  // A different session can write the index of the conversations at each time, and that is not a change of this agent.
  const isInIndex = (file: string) => normalize(file).startsWith(join(CONVERSATIONS_FOLDER, '/'))
  return globSync(files, { cwd: project, exclude }).filter((file) => !isInIndex(file) && lstatSync(join(project, file)).isFile()).sort()
}

function hasSameContent(file: string, original: string): boolean {
  // A link can point to a changed copy, so it is a change also when the content is the same.
  const status = lstatSync(file, { throwIfNoEntry: false })
  if (!status?.isFile()) return false
  const { size, mode } = lstatSync(original)
  return status.size === size && status.mode === mode && readFileSync(file).equals(readFileSync(original))
}

function copy(source: string, target: string): void {
  if (existsSync(target) || lstatSync(target, { throwIfNoEntry: false })) rmSync(target, { recursive: true, force: true })
  mkdirSync(dirname(target), { recursive: true })
  copyFileSync(source, target)
}
