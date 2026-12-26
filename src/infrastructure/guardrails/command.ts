import { z } from 'zod'
import { ALLOW, block, checkedOptions, type GuardrailContext, type GuardrailEvent, type GuardrailResult } from '../../domain/guardrail.ts'
import { BuiltInGuardrail, seconds } from './built-in-guardrail.ts'

interface CommandGuardrailOptions {
  run: string
  fix?: string
  timeout?: number
}

/** Runs a command. An exit code that is not 0 blocks, and the output is the reason. */
export class CommandGuardrail extends BuiltInGuardrail {
  readonly options = z.strictObject({
    run: z.string().describe('The command. `{python}` becomes the command of `tools.python` in `config.yml`, and the same applies to each other tool.'),
    fix: z.string().optional().describe('A command that runs before `run`, for example a formatter.'),
    timeout: seconds.optional(),
  }).describe('Runs a command, for example tests, a linter or a type checker. An exit code that is not 0 blocks, and the output is the reason.')

  async check(event: GuardrailEvent, context: GuardrailContext): Promise<GuardrailResult> {
    const { timeout, ...commands } = checkedOptions<CommandGuardrailOptions>(context.options)
    const run = insertTools(commands.run, context.tools)
    const fix = commands.fix && insertTools(commands.fix, context.tools)
    const options = { timeoutSeconds: timeout, input: JSON.stringify(event) }
    if (fix) await context.run(fix, options)
    const { code, output, timedOut } = await context.run(run, options)
    if (timedOut) return block(`"${run}" did not finish before the time limit.\n${output}`)
    return code === 0 ? ALLOW : block(`"${run}" failed with exit code ${code}.\n${output}`)
  }
}

/** Replaces {name} with the command of that tool. Other text in braces belongs to the shell. */
export function insertTools(text: string, tools: Readonly<Record<string, string>>): string {
  return text.replace(/\{([\w-]+)\}/g, (match, name: string) => tools[name] ?? match)
}
