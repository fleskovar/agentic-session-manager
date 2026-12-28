import assert from 'node:assert/strict'
import { test } from 'node:test'
import { TicketDeclaration } from '../src/application/ticket-declaration.ts'
import { createFolder } from './support.ts'

const verdicts = (declaration: TicketDeclaration, count: number) => Array.from({ length: count }, () => declaration.next().verdict)

test('W18: an agent that declares no result gets 3 reminders, and then the session can end', () => {
  const folder = createFolder({})
  assert.deepEqual(verdicts(new TicketDeclaration(folder), 5), ['block', 'block', 'block', 'allow', 'allow'])
  assert.equal(TicketDeclaration.read(folder), undefined)
})

test('W18: a declared result needs no reminder, and the tool can read it', () => {
  const folder = createFolder({})
  const declaration = new TicketDeclaration(folder)
  declaration.complete('I added a file.', ['The format is JSON.'])
  assert.deepEqual(verdicts(declaration, 1), ['allow'])
  assert.deepEqual(TicketDeclaration.read(folder), { kind: 'complete', report: 'I added a file.', assumptions: ['The format is JSON.'] })
})

test('W18: a declared result is not valid after a guardrail blocks the work', () => {
  const folder = createFolder({})
  const declaration = new TicketDeclaration(folder)
  declaration.complete('Done.', [])
  declaration.reopen()
  assert.equal(TicketDeclaration.read(folder), undefined)
  assert.deepEqual(verdicts(declaration, 4), ['block', 'block', 'block', 'allow'])
})

test('W12: a request for help replaces an earlier result', () => {
  const folder = createFolder({})
  const declaration = new TicketDeclaration(folder)
  declaration.complete('Done.', [])
  assert.equal(declaration.isHelpRequest(), false)
  declaration.requestHelp('Which database?')
  assert.equal(declaration.isHelpRequest(), true)
  assert.deepEqual(TicketDeclaration.read(folder), { kind: 'help', reason: 'Which database?' })
})

// OpenCode can load the plugin again during a session.
test('W18: the count of the reminders stays when the plugin loads again', () => {
  const folder = createFolder({})
  verdicts(new TicketDeclaration(folder), 2)
  assert.deepEqual(verdicts(new TicketDeclaration(folder), 2), ['block', 'allow'])
})
