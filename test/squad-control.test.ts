import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, describe, test } from 'node:test'
import { Cockpit } from '../src/application/cockpit.ts'
import type { SquadOverview, WorkerOverview } from '../src/application/overview.ts'
import { SquadRunner } from '../src/application/squad-runner.ts'
import type { Person } from '../src/domain/interviewer.ts'
import { RunFolder } from '../src/infrastructure/run-folder.ts'
import { SquadFile } from '../src/infrastructure/tickets/squad-file.ts'
import { until } from './background-worker.ts'
import { startFakeModel, type FakeModel } from './fake-model.ts'
import { NO_LPM, readComments, readTeam, runLpm } from './lpm-board.ts'
import { createSquadProject, type SquadTickets } from './squad-project.ts'
import { createFolder } from './support.ts'

// A squad that runs in the background, on a real light-plan board.

process.env.HOME = createFolder({})
delete process.env.XDG_STATE_HOME
process.env.OPENCODE_DISABLE_MODELS_FETCH = '1'

const NOBODY: Person = { isPresent: false, confirm: async () => false }
const TIMES = 'poll_interval: 1s, idle_timeout: 5m'

describe('a squad in the background', { concurrency: 4, skip: NO_LPM }, () => {
  let model: FakeModel
  before(async () => { model = await startFakeModel() })
  after(() => model.close())

  function createSquad(squad: string, tickets: SquadTickets) {
    const base = createSquadProject(model, { squad, tickets })
    base.env.HOME = process.env.HOME!
    const { project } = base
    const cockpit = new Cockpit(project, project)
    const shop = (): SquadOverview => {
      const found = cockpit.overview().squads.find(({ name }) => name === 'shop')
      assert.ok(found)
      return found
    }
    const workerWith = (agent: string, matches: (worker: WorkerOverview) => boolean) => until(`the state of ${agent}`, () => shop().workers.find((worker) => worker.agent === agent && matches(worker)))
    const hasCommand = ({ run }: WorkerOverview) => run?.ticket?.activity.recent.length === 1
    return { ...base, cockpit, shop, workerWith, hasCommand }
  }

  test('a start skips an agent that runs, and "asm squad down" returns the tickets and ends all agents', async () => {
    const { cockpit, shop, workerWith, hasCommand, agent, issue, project, git } = createSquad(`agents:\n  ada: { role: Builder, session_type: dev, ${TIMES} }\n  bob: { session_type: dev, ${TIMES} }\n`, { First: ['Builder', 'echo part > part.txt; sleep 300'] })
    assert.deepEqual(shop().workers.map(({ agent: name, role, state }) => [name, role, state]), [['ada', 'Builder', 'stopped'], ['bob', undefined, 'stopped']])
    await cockpit.start('shop', 'ada', NOBODY)
    await workerWith('ada', hasCommand)
    await cockpit.start('shop', 'ada', NOBODY)
    assert.equal(RunFolder.all(project).length, 1)
    assert.match(readFileSync(cockpit.logFile(RunFolder.all(project)[0]!.id), 'utf8'), /\[worker\] T-4: First\n\[agent\] shell echo part/)

    const { code, stdout, stderr } = await agent('squad', 'down', 'shop')
    assert.equal(code, 0, stderr)
    assert.match(stdout, /The changes are saved/)
    assert.deepEqual([issue('T-4').status, issue('T-4').flag, git('show', 'agent/T-4-attempt-1:part.txt')], ['ready', null, 'part\n'])
    assert.deepEqual(shop().workers.map(({ state }) => state), ['stopped', 'stopped'])
    assert.match((await agent('squad', 'down', 'shop')).stdout, /No agent of the squad "shop" runs/)
  })

  test('a copy does a ticket of the role at the same time, and a ticket that it returns goes to the role', async () => {
    const { cockpit, project, shop, workerWith, hasCommand, agent, issue } = createSquad(`agents:\n  ada: { role: Builder, session_type: dev, ${TIMES} }\n  bob: { session_type: dev, ${TIMES} }\n`, { First: ['Builder', 'sleep 300'], Second: ['Builder', 'sleep 300'] })
    const before = readFileSync(join(project, '.asm/squads/shop.squad.yml'), 'utf8')
    await cockpit.start('shop', 'ada', NOBODY)
    await workerWith('ada', hasCommand)
    await cockpit.copy('shop', 'ada', NOBODY)
    const copy = await workerWith('ada-2', hasCommand)
    assert.deepEqual([copy.copy_of, copy.role], ['ada', 'Builder'])
    assert.deepEqual(shop().workers.map(({ agent: name }) => name), ['ada', 'bob', 'ada-2'])
    assert.notEqual(issue('T-5').assignee, issue('T-4').assignee)
    await assert.rejects(cockpit.copy('shop', 'bob', NOBODY), /role/)

    assert.equal((await agent('squad', 'down', 'shop')).code, 0)
    const builder = readTeam(project).find(({ title }) => title === 'Builder')?.id
    const ticketOfCopy = copy.run?.ticket?.id ?? ''
    assert.deepEqual([issue(ticketOfCopy).status, issue(ticketOfCopy).assignee], ['ready', builder])
    assert.equal(readFileSync(join(project, '.asm/squads/shop.squad.yml'), 'utf8'), before)
  })

  test('a copy does not take a ticket that names the original agent, but it takes the next ticket of the role', async () => {
    const { cockpit, project, workerWith, hasCommand, agent, issue } = createSquad(`agents:\n  ada: { role: Builder, session_type: dev, ${TIMES} }\n`, { First: ['Builder', 'sleep 300'] })
    await cockpit.start('shop', 'ada', NOBODY)
    await workerWith('ada', hasCommand)
    const add = (title: string, assignee: string) => runLpm(project, 'new', 'user_story', title, '--parent', 'T-3', '--status', 'ready', '--assignee', assignee)
    add('Named', 'ada')
    const { assignee } = issue('T-5')
    await cockpit.copy('shop', 'ada', NOBODY)
    await workerWith('ada-2', ({ state }) => state === 'waiting')
    assert.deepEqual([issue('T-5').status, issue('T-5').assignee], ['ready', assignee])

    add('Of the role', 'Builder')
    const copy = await workerWith('ada-2', ({ run }) => run?.ticket !== undefined)
    assert.equal(copy.run?.ticket?.id, 'T-6')
    assert.deepEqual([issue('T-5').status, issue('T-5').assignee], ['ready', assignee])
    assert.equal((await agent('squad', 'down', 'shop')).code, 0)
  })

  test('a parked ticket has the flag "paused", no agent takes it, and a resume gives it to the role with the message', async () => {
    const { cockpit, project, shop, workerWith, hasCommand, agent, issue } = createSquad(`agents:\n  ada: { role: Builder, session_type: dev, ${TIMES} }\n  eve: { role: Builder, session_type: dev, ${TIMES} }\n`, { First: ['Builder', 'echo part > part.txt; sleep 3'] })
    await cockpit.start('shop', 'ada', NOBODY)
    const { run } = await workerWith('ada', hasCommand)
    await cockpit.stop(run!.id, 'park')
    await workerWith('ada', ({ state }) => state === 'stopped')
    assert.equal(issue('T-4').flag, 'paused')
    assert.deepEqual(shop().needsPerson.map(({ id, reason, agent: name }) => [id, reason, name]), [['T-4', 'parked', 'ada']])
    assert.match(shop().needsPerson[0]?.message ?? '', /HANDOVER-NOTE/)

    await cockpit.start('shop', 'eve', NOBODY)
    await workerWith('eve', ({ state }) => state === 'waiting')
    await cockpit.resume('shop', 'T-4', 'USE-EUROS please.')
    assert.deepEqual(shop().needsPerson, [])
    await until('the completed ticket', () => shop().completed.length > 0)
    assert.deepEqual(shop().completed.map(({ id, attempts, agents }) => [id, attempts, agents]), [['T-4', 2, ['ada', 'eve']]])
    const prompts = model.requests.map(({ messages }) => JSON.stringify(messages)).filter((text) => text.includes('USE-EUROS'))
    assert.match(prompts[0] ?? '', /HANDOVER-NOTE/)
    assert.match(readComments(project, 'T-4').join('\n'), /USE-EUROS/)
    assert.equal((await agent('squad', 'down', 'shop')).code, 0)
  })

  test('the upcoming tickets have the predicted order, their state and their owner, and a person can flag one on the board', async () => {
    const { cockpit, project, shop } = createSquad(`agents:\n  ada: { role: Builder, session_type: dev }\n`, { First: ['Builder', 'true'], Second: ['ada', 'true'], Third: ['Ana', 'true'], Fourth: ['Builder', 'true'] })
    runLpm(project, 'set', 'T-4', '--set', 'priority=low')
    runLpm(project, 'set', 'T-5', '--set', 'priority=high')
    runLpm(project, 'link', 'T-4', '--depends-on', 'T-5')
    runLpm(project, 'flag', 'T-7', '--reason', 'help', '--comment', 'Which color?')
    await cockpit.refreshQueue('shop')
    const { upcoming, needsPerson, queueProblem } = shop()
    assert.equal(queueProblem, undefined)
    assert.deepEqual(upcoming.map(({ id, state, assignee, blocked_by }) => [id, state, assignee, blocked_by]), [['T-5', 'ready', 'ada', []], ['T-4', 'blocked', 'Builder', ['T-5']]])
    assert.deepEqual(needsPerson.map(({ id, reason }) => [id, reason]), [['T-7', 'flagged']])
    await cockpit.resume('shop', 'T-7', 'Blue.')
    assert.deepEqual([shop().needsPerson, shop().upcoming.map(({ id }) => id).includes('T-7')], [[], true])
  })

  test('a start keeps the last 10 runs of an agent', () => {
    const { project } = createSquad(`agents:\n  ada: { session_type: dev }\n`, {})
    const member = new SquadFile(project, 'shop', project).member('ada')
    for (let number = 0; number < 12; number += 1) {
      const folder = RunFolder.create(project, { ...member, session_type: 'dev', model: 'a/b', folder: project })
      folder.write({ ...folder.read(), id: folder.id, exit_code: 0, phase: 'stopped' })
      // The name of a folder has the time in milliseconds.
      for (const end = Date.now() + 2; Date.now() < end;);
    }
    assert.equal(RunFolder.all(project).length, 10)
    assert.deepEqual(new SquadRunner(new SquadFile(project, 'shop', project)).active(), [])
  })
})
