import assert from 'node:assert/strict'
import { test } from 'node:test'
import { PermissionGate, type GateSettings } from '../src/application/permission-gate.ts'

// Requirements M5 to M7 of docs/specification.md.

const createGate = (settings: Partial<GateSettings>) => new PermissionGate({ mode: 'manual', isAttended: true, rules: [], ...settings })
const command = { action: 'shell', resources: ['npm test'], effect: 'ask' } as const
const env = { action: 'read', resources: ['.env'], effect: 'ask' } as const

test('M5: with a person, a call that needs an approval becomes a question', () => {
  assert.deepEqual(createGate({}).evaluate(command), { effect: 'ask' })
})

test('M5: with nobody present, the call is refused, and the agent reads the mode and the reason', () => {
  const { effect, message = '' } = createGate({ mode: 'accept_edits', isAttended: false }).evaluate(command)
  assert.equal(effect, 'deny')
  assert.match(message, /"accept_edits".*npm test.*nobody is present/s)
})

test('M5: plan refuses a change also when a person is present', () => {
  const { effect, message = '' } = createGate({ mode: 'plan' }).evaluate({ action: 'edit', resources: ['a.ts'], effect: 'ask' })
  assert.equal(effect, 'deny')
  assert.match(message, /"plan".*a\.ts.*last message/s)
})

test('M5: allow_all asks for a file .env only when a person is present', () => {
  assert.equal(createGate({ mode: 'allow_all' }).evaluate(env).effect, 'ask')
  assert.equal(createGate({ mode: 'allow_all', isAttended: false }).evaluate(env).effect, 'allow')
  assert.equal(createGate({ mode: 'accept_edits', isAttended: false }).evaluate(env).effect, 'deny')
})

test('M7: a new mode applies to the next call', () => {
  const gate = createGate({})
  assert.match(gate.setMode(' allow_all '), /"allow_all"/)
  assert.equal(gate.evaluate(command).effect, 'allow')
})

test('M7: an unknown mode changes nothing, and the message names the present mode and the valid values', () => {
  const gate = createGate({})
  assert.throws(() => gate.setMode('all'), /"all".*"manual".*manual, accept_edits, plan, allow_all/s)
  assert.throws(() => gate.setMode(''), /"manual".*manual, accept_edits, plan, allow_all/s)
  assert.equal(gate.evaluate(command).effect, 'ask')
})
