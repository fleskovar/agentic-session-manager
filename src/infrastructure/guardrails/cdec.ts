import { existsSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { ALLOW, block, checkedOptions, type CommandResult, type GuardrailContext, type GuardrailEvent, type GuardrailResult, type Hook } from '../../domain/guardrail.ts'
import { BuiltInGuardrail, seconds } from './built-in-guardrail.ts'

interface CdecOptions {
  rules?: string[]
  duplicates?: DuplicateOptions
  timeout?: number
}

interface DuplicateOptions {
  threshold: number
  min_tokens: number
  source?: string
}

/** The names of the next types and their members come from the JSON report of cdec. */
interface Violation {
  rule_id: string
  severity: string
  message: string
  key: string
  location?: CodeLocation
}

interface CodeLocation {
  file?: string
  start_line?: number
}

interface CodeUnit {
  qualname: string
  path: string
  line: number
}

interface DuplicatePair {
  score: number
  hint: string
  a: CodeUnit
  b: CodeUnit
}

/** Checks the architecture rules, and prevents new duplicate code. */
export class CdecGuardrail extends BuiltInGuardrail {
  readonly options = z.strictObject({
    rules: z.array(z.string()).optional().describe('The rule files in `.cdec/rules/`. The default is all rules.'),
    duplicates: z.strictObject({
      threshold: z.number().min(0).max(1).describe('How similar two parts of the code must be, from 0 to 1.'),
      min_tokens: z.number().int().min(0).describe('The smallest size of the code that the check compares, in tokens.'),
      source: z.string().optional().describe('The folder that the check compares. The default is the folder in the configuration of `cdec`.'),
    }).optional().describe('Also blocks new duplicate code.'),
    timeout: seconds.optional(),
  }).describe('Checks the architecture rules of the project with `cdec`.')
  override readonly hooks: Hook[] = ['start', 'stop']

  async check(event: GuardrailEvent, context: GuardrailContext): Promise<GuardrailResult> {
    if (event.hook === 'start') {
      // This finds a missing tool or an invalid rule file before the agent starts.
      await violations(context)
      // The agent is not responsible for the duplicates that existed before.
      context.state.duplicates = (await duplicates(context)).map(pairId)
      return ALLOW
    }
    const known = context.state.duplicates as string[]
    const added = (await duplicates(context)).filter((pair) => !known.includes(pairId(pair)))
    const problems = [...(await violations(context)), ...added.map(describePair)]
    return problems.length === 0 ? ALLOW : block(`cdec found these problems:\n${problems.map((problem) => `- ${problem}`).join('\n')}\nCorrect the code. Do not change the rules or add an exception.`)
  }
}

async function violations(context: GuardrailContext): Promise<string[]> {
  const { rules = [] } = checkedOptions<CdecOptions>(context.options)
  const { report, result } = await runCdec(context, `check --format json${rules.map((file) => ` --rules-file ${quote(file)}`).join('')}`)
  if (result.code === 0) return []
  const found = (report as { violations?: Violation[] } | undefined)?.violations?.filter(({ severity }) => severity === 'error') ?? []
  if (found.length === 0) throw new Error(`cdec check failed with exit code ${result.code}.\n${result.output}`)
  return found.map(({ rule_id, message, key, location }) => `${place(location?.file, location?.start_line)}${message} (rule ${rule_id}, ${key})`)
}

async function duplicates(context: GuardrailContext): Promise<DuplicatePair[]> {
  const options = checkedOptions<CdecOptions>(context.options).duplicates
  if (!options) return []
  const source = options.source ? ` ${quote(options.source)}` : ''
  const { report, result } = await runCdec(context, `abstractions${source} --format json --threshold ${options.threshold} --min-tokens ${options.min_tokens}`)
  if (result.code !== 0 || !Array.isArray(report)) throw new Error(`cdec abstractions failed with exit code ${result.code}.\n${result.output}`)
  return report as DuplicatePair[]
}

interface CdecRun {
  report: unknown
  result: CommandResult
}

/** The report goes through a file, because the output of a command is limited to its last part. */
async function runCdec({ folder, tools, options, run }: GuardrailContext, args: string): Promise<CdecRun> {
  const file = join(folder, 'report.json')
  rmSync(file, { force: true })
  const result = await run(`${tools.cdec ?? 'cdec'} ${args} > "$REPORT_FILE"`, { timeoutSeconds: checkedOptions<CdecOptions>(options).timeout, env: { REPORT_FILE: file } })
  if (result.timedOut) throw new Error('cdec did not finish before the time limit.')
  const text = existsSync(file) ? readFileSync(file, 'utf8') : ''
  try {
    return { report: JSON.parse(text), result }
  } catch {
    // With a wrong configuration, cdec prints a message and no JSON object.
    return { report: undefined, result: { ...result, code: result.code || 1, output: `${text}${result.output}` } }
  }
}

/** Without line numbers, because an edit above a function moves it. */
function pairId({ a, b }: DuplicatePair): string {
  return [a, b].map(({ path, qualname }) => `${path}:${qualname}`).sort().join(' ')
}

function describePair({ a, b, score, hint }: DuplicatePair): string {
  return `${place(a.path, a.line)}\`${a.qualname}\` does the same job as \`${b.qualname}\` (${b.path}:${b.line}), score ${score}. ${hint}`
}

function place(file?: string, line?: number): string {
  return file ? `${file}${line ? `:${line}` : ''}: ` : ''
}

function quote(text: string): string {
  return `'${text.replaceAll("'", `'\\''`)}'`
}
