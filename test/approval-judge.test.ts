import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import type { PermissionCall } from '../src/domain/mode-rules.ts'
import { ApprovalJudge, JUDGE_PROMPT } from '../src/infrastructure/opencode/approval-judge.ts'
import { TextModel, type TextRequest } from '../src/infrastructure/opencode/text-model.ts'

// Requirements M11 to M14 of docs/specification.md.

const CALL: PermissionCall = { action: 'shell', resources: ['npm test'], effect: 'ask', metadata: { tool: 'shell', input: { command: 'cd app && npm test' } } }

/** A judge whose model gives these answers one after the other. An Error is a request that fails. */
function createJudge(...answers: (string | Error)[]) {
  const requests: TextRequest[] = []
  const model = new TextModel('opencode/small#low', async (request) => {
    requests.push(request)
    const answer = answers[requests.length - 1] ?? 'ALLOW'
    if (answer instanceof Error) throw answer
    return { text: answer }
  })
  return { judge: new ApprovalJudge(model, '/work/shop'), requests }
}

const ANSWERS: [answer: string, isApproved: boolean, reason: RegExp][] = [
  ['ALLOW', true, /^$/],
  [' ALLOW.\n', true, /^$/],
  ['REFUSE: It deletes\nthe database.', false, /^It deletes the database\.$/],
  ['REFUSE', false, /no reason/],
  ['', false, /no answer/],
  ['I think that you can allow it.', false, /cannot read/],
  ['ALLOW or REFUSE', false, /cannot read/],
  ['ALLOWED only with care', false, /cannot read/],
]

for (const [answer, isApproved, reason] of ANSWERS) {
  test(`M12: the answer ${JSON.stringify(answer)} ${isApproved ? 'allows' : 'refuses'} the call`, async () => {
    const judgement = await createJudge(answer).judge.judge('Test the shop', CALL)
    assert.equal(judgement.isApproved, isApproved)
    assert.match(judgement.reason, reason)
  })
}

test('M11: the model gets the requests, the project folder and the exact call', async () => {
  const { judge, requests } = createJudge()
  await judge.judge('Test the shop\n\nThen stop', CALL)
  const { model, prompt = '' } = requests[0] ?? {}
  assert.deepEqual(model, { providerID: 'opencode', id: 'small', variant: 'low' })
  for (const text of ['Test the shop', 'Then stop', '/work/shop', 'cd app && npm test']) assert.ok(prompt.includes(text), text)
})

test('M11: the model does not get the content of a file', async () => {
  const { judge, requests } = createJudge()
  const input = { path: '/tmp/a.txt', content: 'NEW-TEXT', oldString: 'OLD-TEXT', newString: 'NEW-TEXT' }
  await judge.judge('', { action: 'external_directory', resources: ['/tmp/*'], effect: 'ask', metadata: { tool: 'write', input } })
  assert.match(requests[0]?.prompt ?? '', /"write".*\/tmp\/a\.txt/s)
  assert.doesNotMatch(requests[0]?.prompt ?? '', /NEW-TEXT|OLD-TEXT/)
})

test('M13: an identical call uses the earlier decision, and a different call does not', async () => {
  const { judge, requests } = createJudge('REFUSE: no', 'ALLOW')
  assert.equal((await judge.judge('Test', CALL)).isApproved, false)
  assert.equal((await judge.judge('Test', { ...CALL })).reason, 'no')
  assert.equal(requests.length, 1)
  assert.equal((await judge.judge('Test', { ...CALL, metadata: { tool: 'shell', input: { command: 'cd api && npm test' } } })).isApproved, true)
  assert.equal(requests.length, 2)
  // A new request of the person can change the decision.
  await judge.judge('Test and publish', CALL)
  assert.equal(requests.length, 3)
})

test('M12, M13: a request that fails refuses the call, and the next identical call asks again', async () => {
  const { judge, requests } = createJudge(new Error('offline'), 'ALLOW')
  assert.equal((await judge.judge('Test', CALL)).isApproved, false)
  assert.equal((await judge.judge('Test', CALL)).isApproved, true)
  assert.equal(requests.length, 2)
})

test('M11: the document for the approval model has the same text', () => {
  const document = readFileSync(join(import.meta.dirname, '../docs/features/permission-modes/approval-model.md'), 'utf8')
  assert.ok(document.includes(JUDGE_PROMPT))
})
