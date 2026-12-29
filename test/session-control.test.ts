import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Audience, Autonomy, PermissionMode } from '../src/domain/control.ts'
import type { SessionType } from '../src/domain/session.ts'
import { SessionControl } from '../src/domain/session-control.ts'

// Requirements A1 to A4 of docs/specification.md.

const createControl = (autonomy: Autonomy, audience: Audience, permission_mode: PermissionMode = 'allow_all') => new SessionControl({ autonomy, permission_mode } as SessionType, audience)

const ASKS_PERSON = /ask with the tool `question`/
const ASKS_SQUAD = /call `ask_for_help` with the question/
const DECIDES = /decide yourself/i

const CASES: { autonomy: Autonomy; audience: Audience; hasQuestion: boolean; says: RegExp }[] = [
  { autonomy: 'ask', audience: 'person', hasQuestion: true, says: ASKS_PERSON },
  { autonomy: 'ask', audience: 'ticket', hasQuestion: false, says: ASKS_SQUAD },
  { autonomy: 'auto', audience: 'person', hasQuestion: false, says: DECIDES },
  { autonomy: 'auto', audience: 'ticket', hasQuestion: false, says: DECIDES },
  // Nobody can answer, so the agent must decide.
  { autonomy: 'ask', audience: 'nobody', hasQuestion: false, says: DECIDES },
  { autonomy: 'auto', audience: 'nobody', hasQuestion: false, says: DECIDES },
]

for (const { autonomy, audience, hasQuestion, says } of CASES) {
  test(`A1, A3: autonomy ${autonomy} with the audience ${audience} gives one rule about questions`, () => {
    const control = createControl(autonomy, audience)
    const text = control.instructions()
    assert.deepEqual([ASKS_PERSON, ASKS_SQUAD, DECIDES].filter((rule) => rule.test(text)), [says], text)
    assert.deepEqual(control.permissions(), hasQuestion ? [] : [{ action: 'question', resource: '*', effect: 'deny' }])
  })
}

test('A3: only the agent of a ticket reads about the tools of a ticket', () => {
  for (const { autonomy, audience } of CASES) {
    const text = createControl(autonomy, audience).instructions()
    assert.equal(/ask_for_help/.test(text), audience === 'ticket', `${autonomy} ${audience}`)
  }
})

test('A2: with auto, an unclear requirement is no reason for help', () => {
  assert.match(createControl('auto', 'ticket').instructions(), /An unclear requirement is not a reason/)
})

test('M8: only an agent that starts in plan reads that its last message is the plan', () => {
  const readsPlan = (mode: PermissionMode) => /Your last message is the plan/.test(createControl('ask', 'person', mode).instructions())
  assert.deepEqual([readsPlan('plan'), readsPlan('manual'), readsPlan('allow_all')], [true, false, false])
})

test('M10: only a worker refuses the modes manual and plan', () => {
  for (const mode of ['manual', 'plan'] as const) {
    assert.throws(() => createControl('ask', 'ticket', mode).check(), new RegExp(`"${mode}".*accept_edits, auto or allow_all`))
    createControl('ask', 'person', mode).check()
    createControl('ask', 'nobody', mode).check()
  }
  createControl('ask', 'ticket', 'accept_edits').check()
})

test('M14: auto needs an approval model, for each audience', () => {
  for (const audience of ['person', 'nobody', 'ticket'] as const) {
    const create = (approvalModel?: string) => new SessionControl({ autonomy: 'ask', permission_mode: 'auto', approvalModel } as SessionType, audience)
    assert.throws(() => create().check(), /"auto".*approval_model.*\.asm\/config\.yml/s)
    create('a/b').check()
  }
})
