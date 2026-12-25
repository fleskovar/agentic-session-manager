import { ALLOW, block, checkedOptions, type Guardrail } from '../../domain/guardrail.ts'
import { insertTools } from './command.ts'

interface CoverageFloorOptions {
  run: string
  pattern?: string
  max_decrease?: number
  timeout?: number
}

const PERCENTAGE = '(\\d+(?:\\.\\d+)?)\\s*%'

/** Compares the test coverage with the coverage at the start of the session. */
export const coverageFloor: Guardrail = async (event, { options, state, tools, run }) => {
  const { run: command, pattern = PERCENTAGE, max_decrease = 0, timeout } = checkedOptions<CoverageFloorOptions>(options)
  const text = insertTools(command, tools)
  const { code, output, timedOut } = await run(text, { timeoutSeconds: timeout })
  if (timedOut) return block(`"${text}" did not finish before the time limit.\n${output}`)
  const coverage = lastNumber(output, pattern)
  if (event.hook === 'start') {
    // The task can be to repair the tests, so a failed test does not stop the start.
    if (coverage === undefined) return block(`"${text}" printed no coverage that matches ${pattern}.\n${output}`)
    state.start = coverage
    return ALLOW
  }
  if (code !== 0) return block(`"${text}" failed with exit code ${code}.\n${output}`)
  if (coverage === undefined) return block(`"${text}" printed no coverage that matches ${pattern}.\n${output}`)
  const start = state.start as number
  // The small number removes the rounding error of the subtraction.
  if (coverage >= start - max_decrease - 1e-9) return ALLOW
  return block(`The test coverage is ${coverage}%. At the start it was ${start}%, and the permitted decrease is ${max_decrease} points. Add tests for the new code.\n${output}`)
}

/** Most tools print the total coverage last. */
function lastNumber(output: string, pattern: string): number | undefined {
  const value = [...output.matchAll(new RegExp(pattern, 'g'))].at(-1)?.[1]
  const number = Number(value)
  return value === undefined || Number.isNaN(number) ? undefined : number
}
