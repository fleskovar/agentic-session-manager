import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { z } from 'zod'
import { GuardrailIndex } from '../scripts/guardrail-index.ts'
import { ALLOW } from '../src/domain/guardrail.ts'
import { BuiltInGuardrail } from '../src/infrastructure/guardrails/built-in-guardrail.ts'
import { BUILT_IN } from '../src/infrastructure/guardrails/registry.ts'

class NewGuardrail extends BuiltInGuardrail {
  readonly options

  constructor(options: z.ZodType<Record<string, unknown>>) {
    super()
    this.options = options
  }

  check() {
    return ALLOW
  }
}

const indexWith = (options: z.ZodType<Record<string, unknown>>) => new GuardrailIndex({ ...BUILT_IN, 'new-check': new NewGuardrail(options) }).text()

test('docs/guardrails.md agrees with the code', () => {
  assert.equal(readFileSync(GuardrailIndex.file, 'utf8'), new GuardrailIndex().text(), 'The index is old. Run: npm run docs')
})

test('the index has each built-in check with its options, and each ready-made guardrail with its session types', () => {
  const text = new GuardrailIndex().text()
  for (const name of ['command', 'protected-files', 'coverage-floor', 'progressive-tests', 'cdec']) assert.match(text, new RegExp(`^### \`${name}\`$`, 'm'))
  assert.match(text, /^\| `language` \(required\) \| `python` or `csharp` \| .+ \|$/m)
  assert.match(text, /^\| `duplicates\.threshold` \(required\) \| number \| .+ \|$/m)
  assert.match(text, /^\| `timeout` \| number \| .+ \|$/m)
  assert.match(text, /^\| \[`tests`\]\(.+\) \| The tests and the checks of the project pass \| `command` \| `bug-fixer`, `developer`, `senior-developer` \|$/m)
})

test('a new check is in the index', () => {
  const text = indexWith(z.strictObject({ mode: z.enum(['a', 'b']).optional().describe('Selects a | b.') }).describe('Checks a new thing.'))
  assert.match(text, /^### `new-check`\n\nChecks a new thing\.$/m)
  assert.match(text, /^\| `mode` \| `a` or `b` \| Selects a \\\| b\. \|$/m)
})

test('a check or an option without a description stops the index, and the message names it', () => {
  assert.throws(() => indexWith(z.strictObject({})), /new-check.*description/)
  assert.throws(() => indexWith(z.strictObject({ mode: z.string() }).describe('Checks.')), /new-check.*mode.*description/)
})
