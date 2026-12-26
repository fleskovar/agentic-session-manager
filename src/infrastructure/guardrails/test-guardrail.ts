import { ALLOW, block, type CommandResult, type GuardrailResult, type Hook } from '../../domain/guardrail.ts'
import { BuiltInGuardrail } from './built-in-guardrail.ts'

/** A guardrail that runs only the tests that the changes of the agent affect. */
export abstract class TestGuardrail extends BuiltInGuardrail {
  override readonly hooks: Hook[] = ['start', 'stop']

  protected testResult(command: string, { code, output, timedOut }: CommandResult): GuardrailResult {
    if (timedOut) return block(`The tests did not finish before the time limit: ${command}\n${output}`)
    return code === 0 ? ALLOW : block(`The tests failed with exit code ${code}: ${command}\n${output}`)
  }
}
