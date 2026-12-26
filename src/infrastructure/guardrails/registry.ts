import type { BuiltInGuardrail } from './built-in-guardrail.ts'
import { CdecGuardrail } from './cdec.ts'
import { CommandGuardrail } from './command.ts'
import { CoverageFloor } from './coverage-floor.ts'
import { CSharpTests } from './csharp-tests.ts'
import { ProtectedFiles } from './protected-files.ts'
import { PythonTests } from './python-tests.ts'

/** The names are the values of "use" in guardrail.yml. */
export const BUILT_IN: Record<string, BuiltInGuardrail> = {
  command: new CommandGuardrail(),
  'protected-files': new ProtectedFiles(),
  'coverage-floor': new CoverageFloor(),
  'python-tests': new PythonTests(),
  'csharp-tests': new CSharpTests(),
  cdec: new CdecGuardrail(),
}
