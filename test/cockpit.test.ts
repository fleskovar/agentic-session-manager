import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { appendFileSync, existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, describe, test } from 'node:test'
import { Cockpit } from '../src/application/cockpit.ts'
import type { SquadOverview } from '../src/application/overview.ts'
import type { TicketAttempt } from '../src/domain/attempt.ts'
import { projectStateFolder } from '../src/infrastructure/state.ts'
import { startInBackground, until } from './background-worker.ts'
import { startFakeModel, type FakeModel } from './fake-model.ts'
import { createFolder } from './support.ts'
import { createWorkerProject, type WorkerSetup } from './worker-project.ts'

// What the cockpit says and does, without its screen. The worker, git and OpenCode are real.

// The cockpit runs in this process, so this process and the workers must have the same state folder.
process.env.HOME = createFolder({})
delete process.env.XDG_STATE_HOME

let model: FakeModel
before(async () => { model = await startFakeModel() })
after(() => model.close())

function createCockpit(setup: WorkerSetup) {
  const worker = createWorkerProject(model, setup)
  worker.env.HOME = process.env.HOME!
  const cockpit = new Cockpit(worker.project, worker.project)
  /** The workers that belong to no squad. */
  const others = (): SquadOverview => {
    const squad = cockpit.overview().squads.at(-1)
    assert.ok(squad)
    return squad
  }
  return { ...worker, cockpit, others }
}

const isRunning = (text: string) => spawnSync('pgrep', ['-f', text]).status === 0

describe('the cockpit', { concurrency: 4 }, () => {
  test('a killed ticket waits for the person, and a resume gives it back with the message', async () => {
    const { project, board, cockpit, others, calls, ...worker } = createCockpit({ modelName: 'fake/priced', tickets: [{ id: 'T-1', run: 'echo part > part.txt; sleep 4720' }] })
    writeFileSync(join(board, 'queue.json'), JSON.stringify({ tickets: [{ id: 'T-1', title: 'One', assignee: 'night', state: 'waits_for_person' }, { id: 'T-2', title: 'Two', assignee: 'Night', state: 'ready' }, { id: 'T-3', title: 'Three', assignee: 'Ana', state: 'ready' }] }))
    const { runWith, ended } = startInBackground({ ...worker, project })
    const { run } = await runWith('the command', ({ ticket }) => ticket?.activity.recent.length === 1)
    const [working] = others().workers
    assert.deepEqual([working?.agent, working?.state, working?.isActive, working?.ticketCost], ['night', 'working', true, { amount: 0.02, isComplete: true }])
    assert.equal(others().costToday.amount, 0.02)
    // Tickets of other members of the board are not in the list.
    await until('the list of the provider', () => others().upcoming.length > 0)
    assert.deepEqual(others().upcoming.map(({ id }) => id), ['T-2'])

    await cockpit.stop(run.id, 'kill')
    assert.equal(await ended, 0)
    const { needsPerson, completed, costToday, costTotal, workers } = others()
    assert.deepEqual(needsPerson.map(({ id, reason, agent }) => [id, reason, agent]), [['T-1', 'killed', 'night']])
    assert.deepEqual([completed, workers[0]?.state], [[], 'stopped'])
    assert.deepEqual([costToday, costTotal], [{ amount: 0.02, isComplete: true }, { amount: 0.02, isComplete: true }])

    writeFileSync(join(board, 'queue.json'), '{ "tickets": [] }')
    await cockpit.resume(undefined, 'T-1', 'Use euros.')
    assert.deepEqual(calls().map(({ operation, ticket, message }) => [operation, ticket, operation === 'release' ? message : undefined]), [['fail', 'T-1', undefined], ['release', 'T-1', 'Use euros.']])
    assert.deepEqual(others().needsPerson, [])
  })

  test('the cockpit kills a worker that does not answer, and saves its work', async () => {
    const { project, cockpit, others, calls, git, ...worker } = createCockpit({ tickets: [{ id: 'T-1', run: 'echo part > part.txt; sleep 4721' }] })
    const { child, runWith, ended } = startInBackground({ ...worker, project })
    const { run } = await runWith('the command', ({ ticket }) => ticket?.activity.recent.length === 1)
    await until('the file', () => existsSync(join(project, 'part.txt')))
    child.kill('SIGSTOP')
    const begin = Date.now()
    await cockpit.stop(run.id, 'kill')
    assert.ok(Date.now() - begin < 10_000, `${Date.now() - begin} ms`)
    assert.equal(await ended, 'SIGKILL')
    assert.equal(isRunning('sleep 4721'), false)
    assert.equal(git('show', 'agent/T-1-attempt-1:part.txt'), 'part\n')
    assert.deepEqual(calls().map(({ operation, action, reason, branch }) => [operation, action, reason, branch]), [['fail', 'escalate', 'paused', 'agent/T-1-attempt-1']])
    assert.deepEqual([others().workers[0]?.state, others().needsPerson.map(({ reason }) => reason)], ['failed', ['killed']])
  })

  test('a list from before the board has the result does not hide the ticket', async () => {
    const { project, board, cockpit, others, ...worker } = createCockpit({ tickets: [{ id: 'T-1', run: 'sleep 4723' }] })
    writeFileSync(join(board, 'slow-fail.json'), JSON.stringify({ tickets: [{ id: 'T-1', title: 'One', state: 'waits_for_person' }] }))
    const { runWith, ended } = startInBackground({ ...worker, project })
    const { run } = await runWith('the command', ({ ticket }) => ticket?.activity.recent.length === 1)
    await cockpit.stop(run.id, 'kill')
    await until('the attempt', () => existsSync(join(projectStateFolder(project), 'attempts.jsonl')))
    await cockpit.refreshQueue(undefined)
    assert.ok(existsSync(join(board, 'slow-fail.json')), 'the list came too late for this test')
    assert.equal(await ended, 0)
    const waiting = () => others().needsPerson.map(({ id, reason }) => [id, reason])
    assert.deepEqual(waiting(), [['T-1', 'killed']])
    // That overview asked for a new list. With no wait between the two, this one comes while the list loads.
    assert.deepEqual(waiting(), [['T-1', 'killed']], 'the ticket disappears while the list loads')
    await cockpit.refreshQueue(undefined)
    assert.deepEqual(waiting(), [['T-1', 'killed']])
  })

  test('without the operation "release", the person must return the ticket, and it still waits', async () => {
    const { project, board, cockpit, others, ...worker } = createCockpit({ tickets: [{ id: 'T-1', help: 'Which color?' }] })
    writeFileSync(join(board, 'broken-release'), '')
    writeFileSync(join(board, 'queue.json'), JSON.stringify({ tickets: [{ id: 'T-1', title: 'One', state: 'waits_for_person' }] }))
    assert.equal((await worker.start()).code, 0)
    assert.deepEqual(others().needsPerson.map(({ id, reason }) => [id, reason]), [['T-1', 'escalated']])
    await assert.rejects(cockpit.resume(undefined, 'T-1', ''), /cannot take T-1 back\. Return the ticket yourself/)
    assert.deepEqual(others().needsPerson.map(({ id }) => id), ['T-1'])
    // The person did it on the board, so the next list does not have the ticket.
    writeFileSync(join(board, 'queue.json'), '{ "tickets": [] }')
    await cockpit.refreshQueue(undefined)
    assert.deepEqual(others().needsPerson, [])
  })

  test('a crashed worker shows its ticket, and a resume saves the work and returns the ticket', async () => {
    const { project, cockpit, others, calls, git, ...worker } = createCockpit({ tickets: [{ id: 'T-1', run: 'echo part > part.txt; sleep 4722' }] })
    const { child, runWith, ended } = startInBackground({ ...worker, project })
    await runWith('the command', ({ ticket }) => ticket?.activity.recent.length === 1)
    await until('the file', () => existsSync(join(project, 'part.txt')))
    child.kill('SIGKILL')
    await ended
    assert.deepEqual([others().workers[0]?.state, others().needsPerson.map(({ id, reason }) => [id, reason])], ['crashed', [['T-1', 'crashed']]])
    await until('the end of the agent', () => !isRunning('sleep 4722'))

    await cockpit.resume(undefined, 'T-1', 'Use euros.')
    assert.deepEqual(calls().map(({ operation, action }) => [operation, action]), [['fail', 'retry']])
    assert.match(String(calls()[0]?.message), /Message from a person: Use euros\./)
    assert.equal(git('show', 'agent/T-1-attempt-1:part.txt'), 'part\n')
    assert.deepEqual(others().needsPerson, [])
  })

  test('a worker without a ticket reads no message, and a worker that ended gets no command', async () => {
    const { project, cockpit, ...worker } = createCockpit({ tickets: [], idle: '5m' })
    const { runWith, ended } = startInBackground({ ...worker, project })
    const { run } = await runWith('the wait', ({ phase }) => phase === 'waiting')
    assert.throws(() => cockpit.sendMessage(run.id, 'Hello', false), /has no ticket now/)
    await assert.rejects(cockpit.openConversation(run.id), /has no conversation now/)
    await cockpit.stop(run.id, 'finish')
    assert.equal(await ended, 0)
    await assert.rejects(cockpit.stop(run.id, 'kill'), /does not run now/)
    assert.throws(() => cockpit.sendMessage(run.id, 'Hello', true), /does not run now/)
  })

  test('a provider without the operation "list" gives a reason in place of the tickets', async () => {
    const { project, board, others, ...worker } = createCockpit({ tickets: [{ id: 'T-1', run: 'true' }] })
    writeFileSync(join(board, 'broken-list'), '')
    assert.equal((await worker.start()).code, 0)
    const problem = await until('the answer', () => others().queueProblem)
    assert.match(problem, /The queue gives no list\..*exit code 3/s)
    assert.deepEqual(others().completed.map(({ id, result }) => [id, result]), [['T-1', 'done']])
  })
})

describe('the totals of a squad', () => {
  const attempt = (values: Partial<TicketAttempt>): TicketAttempt => ({
    time: new Date().toISOString(), ticket: 'T-1', title: 'One', squad: 'shop', agent: 'ada', run: 'r1', session_type: 'dev', model: 'a/b',
    seconds: 60, cost: 1, has_price: true, result: 'done', needs_person: false, ...values,
  })

  function overviewOf(attempts: Partial<TicketAttempt>[]): SquadOverview {
    const project = createFolder({ '.asm/session-types/dev.session.yml': 'model: a/b\n', '.asm/squads/shop.squad.yml': 'agents: {}\n' })
    for (const values of attempts) appendFileSync(join(projectStateFolder(project), 'attempts.jsonl'), `${JSON.stringify(attempt(values))}\n`)
    const squad = new Cockpit(project, project).overview().squads.find(({ name }) => name === 'shop')
    assert.ok(squad)
    return squad
  }

  test('a completed ticket is the sum of all its attempts by all agents, and the newest ticket is the first', () => {
    const { completed } = overviewOf([
      { ticket: 'T-1', result: 'killed', needs_person: true, seconds: 100, cost: 1.5 },
      { ticket: 'T-2', title: 'Two', seconds: 5, cost: 0.5 },
      { ticket: 'T-1', agent: 'grace', seconds: 20, cost: 0.25 },
    ])
    assert.deepEqual(completed, [
      { id: 'T-1', title: 'One', result: 'done', attempts: 2, agents: ['ada', 'grace'], seconds: 120, cost: { amount: 1.75, isComplete: true } },
      { id: 'T-2', title: 'Two', result: 'done', attempts: 1, agents: ['ada'], seconds: 5, cost: { amount: 0.5, isComplete: true } },
    ])
  })

  test('today has only the attempts of today, and another squad has its own cost', () => {
    const { costToday, costTotal } = overviewOf([{ time: '2020-01-01T10:00:00.000Z', cost: 7 }, { cost: 2 }, { squad: 'other', cost: 50 }, { squad: undefined, cost: 50 }])
    assert.deepEqual([costToday.amount, costTotal.amount], [2, 9])
  })

  test('the cost is not complete when one attempt used a model without a price', () => {
    assert.deepEqual(overviewOf([{ cost: 2 }, { cost: 0, has_price: false }]).costTotal, { amount: 2, isComplete: false })
  })

  test('a ticket that waits or that is in the queue again is not complete', () => {
    const { completed, needsPerson } = overviewOf([{ ticket: 'T-1', result: 'returned' }, { ticket: 'T-2', result: 'escalated', needs_person: true, message: 'Which color?' }])
    assert.deepEqual(completed, [])
    assert.deepEqual(needsPerson.map(({ id, reason, message }) => [id, reason, message]), [['T-2', 'escalated', 'Which color?']])
  })
})
