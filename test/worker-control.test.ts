import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, describe, test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { attemptsOf, startInBackground, until } from './background-worker.ts'
import { startFakeModel, type FakeModel } from './fake-model.ts'
import { createWorkerProject, type TestTicket, type WorkerSetup } from './worker-project.ts'

// What a person can see of a worker, and what the worker does with the commands of a person.

let model: FakeModel
before(async () => { model = await startFakeModel() })
after(() => model.close())

const createWorker = (setup: WorkerSetup) => createWorkerProject(model, setup)
const CHECK = (command: string) => ({ '.asm/guardrails/check/guardrail.yml': `use: command\nmax_blocks: 0\noptions: { run: "${command}" }\n` })
const isRunning = (text: string) => spawnSync('pgrep', ['-f', text]).status === 0
const addTickets = (board: string, tickets: TestTicket[]) =>
  writeFileSync(join(board, 'tickets.json'), JSON.stringify(tickets.map(({ id, run, prompt }) => ({ id, title: `Title of ${id}`, prompt: prompt ?? `RUN ${run}` }))))

describe('a worker that a person watches', { concurrency: 4 }, () => {
  test('the run shows the ticket, the present command, the changed files and the cost in 2 seconds', async () => {
    const worker = createWorker({ modelName: 'fake/priced', tickets: [{ id: 'T-1', run: 'echo b >> a.txt; echo n > new.txt; sleep 4' }] })
    const { runWith, ended } = startInBackground(worker)
    const begin = await until('the files of the agent', () => existsSync(join(worker.project, 'new.txt')) && Date.now())
    const { run } = await runWith('the changed files', ({ ticket }) => ticket?.changes.length === 2)
    assert.ok(Date.now() - begin < 4000)
    assert.deepEqual([run.agent, run.squad, run.session_type, run.model, run.phase], ['night', undefined, 'dev', 'fake/priced', 'working'])
    assert.deepEqual([run.ticket?.id, run.ticket?.title, run.ticket?.attempt], ['T-1', 'Title of T-1', 1])
    assert.deepEqual(run.ticket?.changes, [{ path: 'a.txt', status: 'M', added: 1, deleted: 0 }, { path: 'new.txt', status: 'A', added: 1, deleted: 0 }])
    assert.deepEqual(run.ticket?.activity.recent.map(({ tool, target, seconds }) => [tool, target, seconds]), [['shell', 'echo b >> a.txt; echo n > new.txt; sleep 4', undefined]])

    assert.equal(await ended, 0)
    const { run: last, folder } = await runWith('the end', ({ exit_code }) => exit_code !== undefined)
    assert.deepEqual([last.phase, last.exit_code, last.ticket, last.has_price, folder.isAlive()], ['stopped', 0, undefined, true, false])
    // Three answers cost 0.02 USD each: the command, the declaration and the last text. The title of the conversation can cost the same.
    assert.ok(last.cost > 0.059, `${last.cost}`)
    assert.deepEqual(attemptsOf(worker).map(({ ticket, result, cost, has_price, needs_person }) => [ticket, result, cost, has_price, needs_person]), [['T-1', 'done', last.cost, true, false]])
  })

  test('a model without a price is not free', async () => {
    const worker = createWorker({ tickets: [{ id: 'T-1', run: 'true' }] })
    assert.equal((await worker.start()).code, 0)
    assert.deepEqual(attemptsOf(worker).map(({ cost, has_price }) => [cost, has_price]), [[0, false]])
  })

  test('only the user can read the connection, and it exists only while the agent works', async () => {
    const worker = createWorker({ tickets: [{ id: 'T-1', run: 'sleep 2' }] })
    const { runWith, ended, stderr } = startInBackground(worker)
    const { folder } = await runWith('a connection', ({ phase }) => phase === 'working')
    const connection = folder.connection()
    assert.ok(connection)
    assert.equal(statSync(join(folder.logFile, '../connection.json')).mode & 0o777, 0o600)
    assert.equal((await fetch(`${connection.url}/api/session/active`)).status, 401)
    assert.equal(await ended, 0)
    assert.equal(folder.connection(), undefined)
    assert.doesNotMatch(JSON.stringify(folder.read()) + stderr(), new RegExp(connection.password))
  })

  test('a message reaches the agent after its present command, and the report names it', async () => {
    const worker = createWorker({ tickets: [{ id: 'T-1', run: 'sleep 2; echo first > first.txt' }] })
    const { runWith, ended } = startInBackground(worker)
    const { folder } = await runWith('the command', ({ ticket }) => ticket?.activity.recent.length === 1)
    folder.send({ kind: 'message', text: 'RUN cp first.txt second.txt', interrupt: false })
    assert.equal(await ended, 0)
    assert.equal(worker.git('show', 'main:second.txt'), 'first\n')
    const [completed] = worker.calls()
    assert.equal(completed?.operation, 'complete')
    assert.match(String(completed?.report), /Messages from a person:\n\n- RUN cp first\.txt second\.txt/)
  })

  test('a message with an interrupt stops the present command', async () => {
    const worker = createWorker({ tickets: [{ id: 'T-1', run: 'sleep 47; echo late > late.txt' }] })
    const { runWith, ended } = startInBackground(worker)
    const { folder } = await runWith('the command', ({ ticket }) => ticket?.activity.recent.length === 1)
    const sent = Date.now()
    folder.send({ kind: 'message', text: 'RUN echo now > now.txt', interrupt: true })
    await until('the new command', () => existsSync(join(worker.project, 'now.txt')))
    assert.ok(Date.now() - sent < 3000, `${Date.now() - sent} ms`)
    assert.equal(await ended, 0)
    assert.equal(worker.git('show', 'main:now.txt'), 'now\n')
    assert.throws(() => worker.git('show', 'main:late.txt'))
  })

  test('"finish" completes the ticket and starts no other ticket', async () => {
    const worker = createWorker({ tickets: [{ id: 'T-1', run: 'sleep 2; echo one > one.txt' }, { id: 'T-2', run: 'true' }] })
    const { runWith, ended } = startInBackground(worker)
    const { folder } = await runWith('the command', ({ phase }) => phase === 'working')
    folder.send({ kind: 'stop', mode: 'finish' })
    assert.equal(await ended, 0)
    assert.deepEqual(worker.calls().map(({ operation, ticket }) => [operation, ticket]), [['complete', 'T-1']])
    assert.deepEqual(worker.subjects(), ['T-1: Title of T-1', 'start'])
  })

  test('a stop request ends a worker that waits for a ticket', async () => {
    const worker = createWorker({ tickets: [], idle: '5m' })
    const { runWith, ended } = startInBackground(worker)
    const { folder } = await runWith('the wait', ({ phase }) => phase === 'waiting')
    const sent = Date.now()
    folder.send({ kind: 'stop', mode: 'park' })
    assert.equal(await ended, 0)
    assert.ok(Date.now() - sent < 3000)
  })

  test('"park" gets a handover note, saves the work, runs no stop guardrail and waits for the person', async () => {
    const worker = createWorker({ settings: 'guardrails: [check]\n', files: CHECK('touch checked.txt; false'), tickets: [{ id: 'T-1', run: 'echo part > part.txt; sleep 2' }, { id: 'T-2', run: 'true' }] })
    const { runWith, ended } = startInBackground(worker)
    const { folder } = await runWith('the command', ({ ticket }) => ticket?.activity.recent.length === 1)
    folder.send({ kind: 'stop', mode: 'park' })
    await runWith('the parking', ({ phase }) => phase === 'parking')
    assert.equal(await ended, 0)

    const [failed, ...others] = worker.calls()
    assert.deepEqual(others, [])
    assert.deepEqual([failed?.operation, failed?.action, failed?.reason, failed?.branch], ['fail', 'escalate', 'paused', 'agent/T-1-attempt-1'])
    assert.match(String(failed?.message), /HANDOVER-NOTE/)
    assert.doesNotMatch(String(failed?.report), /Messages from a person/)
    assert.equal(worker.git('show', 'agent/T-1-attempt-1:part.txt'), 'part\n')
    assert.equal(existsSync(join(worker.project, 'checked.txt')), false)
    assert.deepEqual(attemptsOf(worker).map(({ result, needs_person, saved }) => [result, needs_person, saved]), [['parked', true, { branch: 'agent/T-1-attempt-1', note: 'HANDOVER-NOTE' }]])
  })

  test('"kill" ends the agent and its command in one second, and saves the work', async () => {
    const worker = createWorker({ tickets: [{ id: 'T-1', run: 'echo part > part.txt; sleep 4711' }, { id: 'T-2', run: 'true' }] })
    const { runWith, ended } = startInBackground(worker)
    const { folder } = await runWith('the command', ({ ticket }) => ticket?.activity.recent.length === 1)
    await until('the file', () => existsSync(join(worker.project, 'part.txt')))
    assert.equal(isRunning('sleep 4711'), true)
    const sent = Date.now()
    folder.send({ kind: 'stop', mode: 'kill' })
    await until('the end of the command', () => !isRunning('sleep 4711'))
    assert.ok(Date.now() - sent < 1000, `${Date.now() - sent} ms`)
    assert.equal(await ended, 0)
    assert.deepEqual(worker.calls().map(({ operation, action, reason, branch }) => [operation, action, reason, branch]), [['fail', 'escalate', 'paused', 'agent/T-1-attempt-1']])
    assert.equal(worker.git('show', 'agent/T-1-attempt-1:part.txt'), 'part\n')
    assert.deepEqual(attemptsOf(worker).map(({ result, saved }) => [result, saved]), [['killed', { branch: 'agent/T-1-attempt-1' }]])
  })

  test('the next agent continues a parked ticket from the files and the note, and the ticket gets one commit', async () => {
    const worker = createWorker({ tickets: [{ id: 'T-1', run: 'echo part > part.txt; sleep 2' }] })
    const first = startInBackground(worker)
    const { folder } = await first.runWith('the command', ({ ticket }) => ticket?.activity.recent.length === 1)
    folder.send({ kind: 'stop', mode: 'park' })
    assert.equal(await first.ended, 0)

    addTickets(worker.board, [{ id: 'T-1', run: 'cat part.txt > copy-continued.txt' }])
    const { code, stderr } = await worker.start()
    assert.equal(code, 0, stderr)
    assert.match(model.sentText('copy-continued.txt'), /Earlier work on this ticket[^]*agent\/T-1-attempt-1[^]*HANDOVER-NOTE/)
    assert.deepEqual(worker.subjects(), ['T-1: Title of T-1', 'start'])
    assert.equal(worker.git('show', 'main:copy-continued.txt'), 'part\n')
    assert.equal(worker.git('show', 'main:part.txt'), 'part\n')
    assert.deepEqual(attemptsOf(worker).map(({ result }) => result), ['parked', 'done'])
  })

  test('the agent gets the names of the files that have conflicts with newer commits', async () => {
    const worker = createWorker({ tickets: [{ id: 'T-1', run: 'echo mine > a.txt; sleep 2' }] })
    const first = startInBackground(worker)
    const { folder } = await first.runWith('the command', ({ ticket }) => ticket?.activity.recent.length === 1)
    folder.send({ kind: 'stop', mode: 'kill' })
    await first.ended
    writeFileSync(join(worker.project, 'a.txt'), 'theirs\n')
    worker.git('commit', '--quiet', '--all', '--message', 'newer')

    addTickets(worker.board, [{ id: 'T-1', run: 'echo both-resolved > a.txt' }])
    const { code, stderr } = await worker.start()
    assert.equal(code, 0, stderr)
    assert.match(model.sentText('both-resolved'), /have conflicts with newer commits\. Resolve them first: a\.txt/)
    assert.equal(worker.git('show', 'main:a.txt'), 'both-resolved\n')
  })

  test('the next start returns the ticket of a crashed worker, and the next agent continues its work', async () => {
    const worker = createWorker({ tickets: [{ id: 'T-1', run: 'echo part > part.txt; sleep 4712' }] })
    const first = startInBackground(worker)
    const { folder } = await first.runWith('the command', ({ ticket }) => ticket?.activity.recent.length === 1)
    await until('the file', () => existsSync(join(worker.project, 'part.txt')))
    first.child.kill('SIGKILL')
    await first.ended
    assert.deepEqual([folder.isAlive(), folder.read().exit_code, folder.read().ticket?.id], [false, undefined, 'T-1'])
    await until('the end of the agent', () => !isRunning('sleep 4712'))

    addTickets(worker.board, [{ id: 'T-1', run: 'cat part.txt > after-crash.txt' }])
    const { code, stderr } = await worker.start()
    assert.equal(code, 0, stderr)
    assert.deepEqual(worker.calls().map(({ operation, action, branch }) => [operation, action, branch]), [['fail', 'retry', 'agent/T-1-attempt-1'], ['complete', undefined, undefined]])
    assert.equal(worker.git('show', 'main:after-crash.txt'), 'part\n')
    assert.deepEqual(worker.subjects(), ['T-1: Title of T-1', 'start'])
    assert.equal(folder.read().exit_code, 1)
    assert.deepEqual(attemptsOf(worker).map(({ result }) => result), ['returned', 'done'])
  })

  test('a start returns no ticket of a worker that is alive', async () => {
    const worker = createWorker({ tickets: [{ id: 'T-1', run: 'sleep 4' }] })
    const first = startInBackground(worker)
    await first.runWith('the command', ({ ticket }) => ticket?.activity.recent.length === 1)
    // The same folder and the same identity.
    await worker.start()
    assert.equal(await first.ended, 0)
    assert.deepEqual(worker.calls().map(({ operation, ticket }) => [operation, ticket]), [['complete', 'T-1']])
  })

  test('while a person is in the conversation, the agent gets no reminder and the time limit waits. Then the agent continues alone', async () => {
    const worker = createWorker({ worker: 'ticket_timeout: 4s\n', tickets: [{ id: 'T-1', prompt: 'QUESTION-ONCE Which color W-attended?' }] })
    const { runWith, ended } = startInBackground(worker)
    // The lock must exist before the agent stops, so the person comes during the setup.
    const { folder } = await runWith('the ticket', ({ ticket }) => ticket !== undefined)
    const hasQuestion = () => model.requests.some((request) => JSON.stringify(request.messages).includes('W-attended'))
    await folder.watch(async () => {
      await until('the question of the agent', hasQuestion)
      // Longer than "ticket_timeout".
      await sleep(5000)
    })
    assert.equal(await ended, 0)
    const texts = model.requests.map((request) => JSON.stringify(request.messages)).filter((text) => text.includes('W-attended'))
    assert.ok(texts.some((text) => text.includes('The person left the conversation')))
    assert.ok(!texts.some((text) => text.includes('You stopped, but you did not declare')))
    assert.deepEqual(worker.calls().map(({ operation }) => operation), ['complete'])
  })
})
