import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { z } from 'zod'
import { ALLOW, block, checkedOptions, type GuardrailAnswer, type GuardrailContext, type GuardrailDependencies, type GuardrailEvent, type GuardrailResult } from '../../domain/guardrail.ts'
import { projectStateFolder } from '../state.ts'
import { seconds } from './built-in-guardrail.ts'
import { TestGuardrail } from './test-guardrail.ts'

interface PythonTestsOptions {
  args?: string
  timeout?: number
}

/** Runs the affected tests with pytest. The plugin pytest-testmon selects them. */
export class PythonTests extends TestGuardrail {
  readonly options = z.strictObject({
    args: z.string().optional().describe('More arguments for `pytest`, for example the folder of the tests.'),
    timeout: seconds.optional(),
  }).describe('Runs only the Python tests that the changes of the agent affect, with `pytest`.')

  check(event: GuardrailEvent, context: GuardrailContext): GuardrailAnswer {
    return event.hook === 'start' ? this.#checkTestmon(context) : this.#runTests(context)
  }

  override dependencies(): GuardrailDependencies {
    return { python: ['pytest', 'pytest-testmon'], npm: [] }
  }

  async #checkTestmon({ tools, run }: GuardrailContext): Promise<GuardrailResult> {
    const { code, output } = await run(`${tools.python ?? 'python'} -c "import testmon"`)
    return code === 0 ? ALLOW : block(`pytest-testmon is not available. Run "agent guardrails install".\n${output}`)
  }

  async #runTests({ project, tools, options, run }: GuardrailContext): Promise<GuardrailResult> {
    const { args = '', timeout } = checkedOptions<PythonTestsOptions>(options)
    const command = `${tools.python ?? 'python'} -m pytest --testmon ${args}`.trim()
    const result = await run(command, { env: { TESTMON_DATAFILE: this.#dataFile(project, args) }, timeoutSeconds: timeout })
    // pytest returns 5 when it runs no test.
    return result.code === 5 && !result.timedOut ? ALLOW : this.testResult(command, result)
  }

  /**
   * Later sessions use this file too, so that they do not run all tests again. Testmon does not run a passed test
   * again, also when the arguments are different. Thus each value of `args` has its own file.
   */
  #dataFile(project: string, args: string): string {
    const id = args && `-${createHash('sha256').update(args).digest('hex').slice(0, 12)}`
    return join(projectStateFolder(project), `testmon${id}.sqlite`)
  }
}
