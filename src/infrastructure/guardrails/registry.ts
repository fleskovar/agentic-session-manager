import type { BuiltInGuardrail } from './built-in-guardrail.ts'
import { CdecGuardrail } from './cdec.ts'
import { CommandGuardrail } from './command.ts'
import { CoverageFloor } from './coverage-floor.ts'
import { ProgressiveTests } from './progressive-tests.ts'
import { ProtectedFiles } from './protected-files.ts'

/** The names are the values of "use" in guardrail.yml. */
export const BUILT_IN: Record<string, BuiltInGuardrail> = {
  command: new CommandGuardrail(),
  'protected-files': new ProtectedFiles(),
  'coverage-floor': new CoverageFloor(),
  'progressive-tests': new ProgressiveTests(),
  cdec: new CdecGuardrail(),
}
