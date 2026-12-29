import assert from 'node:assert/strict'
import { test } from 'node:test'
import { PermissionGate, type GateSettings } from '../src/application/permission-gate.ts'
import { ApprovalJudge } from '../src/infrastructure/opencode/approval-judge.ts'
import { TextModel } from '../src/infrastructure/opencode/text-model.ts'

// Requirements M5, M7, M12 and M14 of docs/specification.md.

const createGate = (settings: Partial<GateSettings>, judge?: ApprovalJudge) => new PermissionGate({ mode: 'manual', isAttended: true, rules: [], ...settings }, judge)
const createJudge = (answer: string) => new ApprovalJudge(new TextModel('a/b', async () => ({ text: answer })), '/work')
const readTask = async () => 'Test the shop'
const noTask = async () => { throw new Error('This call needs no judgement.') }
const command = { action: 'shell', resources: ['npm test'], effect: 'ask' } as const
const env = { action: 'read', resources: ['.env'], effect: 'ask' } as const

test('M5: with a person, a call that needs an approval becomes a question', async () => {
  assert.deepEqual(await createGate({}).evaluate(command, noTask), { effect: 'ask' })
})

test('M5: with nobody present, the call is refused, and the agent reads the mode and the reason', async () => {
  const { effect, message = '' } = await createGate({ mode: 'accept_edits', isAttended: false }).evaluate(command, noTask)
  assert.equal(effect, 'deny')
  assert.match(message, /"accept_edits".*npm test.*nobody is present/s)
})

test('M5: plan refuses a change also when a person is present', async () => {
  const { effect, message = '' } = await createGate({ mode: 'plan' }).evaluate({ action: 'edit', resources: ['a.ts'], effect: 'ask' }, noTask)
  assert.equal(effect, 'deny')
  assert.match(message, /"plan".*a\.ts.*last message/s)
})

test('M5: allow_all asks for a file .env only when a person is present', async () => {
  assert.equal((await createGate({ mode: 'allow_all' }).evaluate(env, noTask)).effect, 'ask')
  assert.equal((await createGate({ mode: 'allow_all', isAttended: false }).evaluate(env, noTask)).effect, 'allow')
  assert.equal((await createGate({ mode: 'accept_edits', isAttended: false }).evaluate(env, noTask)).effect, 'deny')
})

test('M7: a new mode applies to the next call', async () => {
  const gate = createGate({})
  assert.match(gate.setMode(' allow_all '), /"allow_all"/)
  assert.equal((await gate.evaluate(command, noTask)).effect, 'allow')
})

test('M7: an unknown mode changes nothing, and the message names the present mode and the valid values', async () => {
  const gate = createGate({})
  assert.throws(() => gate.setMode('all'), /"all".*"manual".*manual, accept_edits, plan, auto, allow_all/s)
  assert.throws(() => gate.setMode(''), /"manual".*manual, accept_edits, plan, auto, allow_all/s)
  assert.equal((await gate.evaluate(command, noTask)).effect, 'ask')
})

test('M12: in auto, the approval model decides, and a refusal has its reason', async () => {
  assert.deepEqual(await createGate({ mode: 'auto' }, createJudge('ALLOW')).evaluate(command, readTask), { effect: 'allow' })
  const refused = createJudge('REFUSE: It publishes the code.')
  const attended = await createGate({ mode: 'auto' }, refused).evaluate(command, readTask)
  assert.equal(attended.effect, 'ask')
  assert.match(attended.message ?? '', /It publishes the code\./)
  const alone = await createGate({ mode: 'auto', isAttended: false }, refused).evaluate(command, readTask)
  assert.equal(alone.effect, 'deny')
  assert.match(alone.message ?? '', /"auto".*npm test.*It publishes the code\./s)
})

test('M14: without an approval model, /mode auto names the key and changes nothing', async () => {
  const gate = createGate({})
  assert.throws(() => gate.setMode('auto'), /approval_model.*\.asm\/config\.yml/s)
  assert.equal((await gate.evaluate(command, noTask)).effect, 'ask')
  assert.match(createGate({}, createJudge('ALLOW')).setMode('auto'), /"auto"/)
})
