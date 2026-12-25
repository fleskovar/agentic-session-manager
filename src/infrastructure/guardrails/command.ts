import { ALLOW, block, checkedOptions, type Guardrail } from '../../domain/guardrail.ts'

interface CommandGuardrailOptions {
  run: string
  fix?: string
  timeout?: number
}

/** Runs a command. An exit code that is not 0 blocks, and the output is the reason. */
export const command: Guardrail = async (event, context) => {
  const { timeout, ...commands } = checkedOptions<CommandGuardrailOptions>(context.options)
  const run = insertTools(commands.run, context.tools)
  const fix = commands.fix && insertTools(commands.fix, context.tools)
  const options = { timeoutSeconds: timeout, input: JSON.stringify(event) }
  if (fix) await context.run(fix, options)
  const { code, output, timedOut } = await context.run(run, options)
  if (timedOut) return block(`"${run}" did not finish before the time limit.\n${output}`)
  return code === 0 ? ALLOW : block(`"${run}" failed with exit code ${code}.\n${output}`)
}

/** Replaces {name} with the command of that tool. Other text in braces belongs to the shell. */
export function insertTools(text: string, tools: Readonly<Record<string, string>>): string {
  return text.replace(/\{([\w-]+)\}/g, (match, name: string) => tools[name] ?? match)
}
