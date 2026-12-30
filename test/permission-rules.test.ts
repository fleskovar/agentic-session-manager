import assert from 'node:assert/strict'
import { test } from 'node:test'
import { PermissionRules } from '../src/domain/permission-rules.ts'

// Requirement H35 of docs/specification.md. test/mode-rules.test.ts has the forms of a pattern.

const rules = new PermissionRules([
  { action: 'edit', resource: '*', effect: 'deny' },
  { action: 'edit', resource: 'docs/*', effect: 'allow' },
  { action: 'edit', resource: 'docs/adr/*', effect: 'ask' },
])

test('the last rule that matches decides', () => {
  assert.deepEqual(['src/a.ts', 'docs/a.md', 'docs/adr/1.md'].map((path) => rules.effectFor('edit', path)), ['deny', 'allow', 'ask'])
})

test('a call that no rule matches has no effect from the rules', () => {
  assert.equal(rules.effectFor('shell', 'ls'), undefined)
})
