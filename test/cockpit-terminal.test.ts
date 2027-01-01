import assert from 'node:assert/strict'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, describe, test } from 'node:test'
import { until } from './background-worker.ts'
import { startFakeModel, type FakeModel } from './fake-model.ts'
import { NO_LPM } from './lpm-board.ts'
import { sessionFile } from './support.ts'
import { createSquadProject, type SquadTickets } from './squad-project.ts'
import { NO_PYTHON, openTerminal } from './terminal.ts'

// A person in a terminal: the keys, the screen and the other programs that get the terminal.

const CLI = join(import.meta.dirname, '../src/entry/cli.ts')
const [UP, ENTER, ESCAPE, CTRL_C] = ['\x1b[A', '\r', '\x1b', '\x03']
const TIMES = 'poll_interval: 1s, idle_timeout: 5m'

describe('the cockpit in a terminal', { concurrency: 3, skip: NO_LPM || NO_PYTHON }, () => {
  let model: FakeModel
  before(async () => { model = await startFakeModel() })
  after(() => model.close())

  function openSquad(tickets: SquadTickets, settings = '', size?: [number, number]) {
    const base = createSquadProject(model, { squad: `agents:\n  ada: { role: Builder, session_type: dev, ${TIMES} }\n`, tickets, settings, modelName: 'fake/priced' })
    const terminal = openTerminal([process.execPath, CLI, 'squad', 'up', 'shop'], { cwd: base.project, env: base.env, size })
    const close = async () => {
      terminal.close()
      await base.agent('squad', 'down', 'shop')
    }
    return { ...base, terminal, close }
  }

  test('a person kills a worker, resumes its ticket with a message and starts the worker again. The worker continues after the close', async () => {
    const { terminal, issue, agent, close } = openSquad({ First: ['Builder', 'echo part > part.txt; sleep 300'] }, '', [80, 24])
    try {
      await terminal.shows(/> ada +priced +T-4 +shell echo/)
      terminal.press('k')
      await terminal.shows(/Kill ada\?/)
      terminal.press('n')
      await terminal.shows(/k kill/)
      assert.match(terminal.text(), /T-4 +shell echo/)
      terminal.press('k')
      await terminal.shows(/Kill ada\?/)
      terminal.press('y')
      await terminal.shows(/NEEDS YOU\n {2}T-4 +First +killed by you/)
      assert.equal(issue('T-4').flag, 'paused')

      terminal.press(UP)
      await terminal.shows(/r resume/)
      terminal.press('r')
      await terminal.shows(/Message for the next agent/)
      terminal.press(`Use euros.${ENTER}`)
      await terminal.shows(/T-4 is in the queue again/)
      assert.equal(issue('T-4').flag, null)
      await terminal.shows(/s start/)
      terminal.press('s')
      await terminal.shows(/> ada +priced +T-4 +shell echo/)

      terminal.press('q')
      await terminal.shows(/1 worker continues\. To see it again: asm cockpit/)
      assert.deepEqual(await terminal.exit(), { code: 0 })
      assert.equal(issue('T-4').status, 'in_progress')
      assert.match((await agent('cockpit')).stderr, /The cockpit needs a terminal/)
    } finally {
      await close()
    }
  })

  test('one key parks each worker of the squad, and the questions of a start get the terminal', async () => {
    const { terminal, project, issue, close } = openSquad({ First: ['Builder', 'sleep 3'] })
    try {
      await terminal.shows(/> ada +priced +T-4 +shell sleep/)
      terminal.press('P')
      await terminal.shows(/NEEDS YOU\n {2}T-4 +First +parked by you/)
      await terminal.shows(/ada +priced +- +stopped/)
      await until('the flag', () => issue('T-4').flag === 'paused')
      const type = join(project, sessionFile('dev'))
      writeFileSync(type, readFileSync(type, 'utf8').replace('model: fake/priced', 'model: anthropic/claude-haiku-5-5'))
      terminal.press('s')
      await terminal.shows(/needs the account "anthropic"/)
      await terminal.shows(/Log in|API key|Connect/i)
      terminal.press(CTRL_C)
      await terminal.shows(/Try again\?/)
      terminal.press(`n${ENTER}`)
      await terminal.shows(/WORKERS[^]*ada +[^]*q close/)
    } finally {
      await close()
    }
  })

  test('the live conversation obeys the rules of the session type, and the agent continues after the person leaves', async () => {
    const settings = 'permissions: [{ action: shell, resource: "touch *", effect: deny }]\n'
    const { terminal, worktree, issue, close } = openSquad({ First: ['Builder', 'echo part > part.txt; sleep 12'] }, settings)
    try {
      await terminal.shows(/> ada +priced +T-4 +shell echo/)
      terminal.press('o')
      await terminal.shows(/Running command/)
      terminal.press('RUN touch forbidden.txt')
      await terminal.shows(/RUN touch forbidden\.txt/)
      terminal.press(ENTER)
      await until('the refused call', () => model.requests.some(({ messages }) => messages.at(-1)?.role === 'tool' && /touch forbidden/.test(JSON.stringify(messages))))
      assert.match(model.toolResult('touch forbidden.txt'), /den(y|ied)|not allowed|permission/i)
      assert.equal(existsSync(join(worktree('ada'), 'forbidden.txt')), false)
      terminal.press(CTRL_C)
      await terminal.shows(/WORKERS[^]*COMPLETED[^]*T-4 +done/)
      await until('the closed ticket', () => issue('T-4').status === 'done')
      assert.deepEqual([terminal.press('q'), await terminal.exit()], [undefined, { code: 0 }])
    } finally {
      await close()
    }
  })

  test('a person sends a message with an interrupt, reads the log, and the screen follows a new size', async () => {
    const { terminal, worktree, close } = openSquad({ First: ['Builder', 'sleep 300'] })
    try {
      await terminal.shows(/> ada +priced +T-4 +shell sleep/)
      terminal.press(ENTER)
      await terminal.shows(/ACTIVITY[^]*shell +sleep 300/)
      terminal.press('l')
      await terminal.shows(/\[agent\] shell sleep 300/)
      terminal.press('q')
      await terminal.shows(/esc back/)
      terminal.press('i')
      await terminal.shows(/Interrupt ada:/)
      terminal.press(`RUN echo now > now.txt; sleep 5${ENTER}`)
      await terminal.shows(/A {2}now\.txt +\+1 -0/)
      assert.ok(existsSync(join(worktree('ada'), 'now.txt')))
      terminal.press(ESCAPE)
      await terminal.shows(/WORKERS/)
      terminal.resize(80, 24)
      const text = await until('the smaller screen', () => terminal.text().split('\n').every((line) => line.length <= 80) && /WORKERS/.test(terminal.text()) && terminal.text())
      assert.match(text, /ada +priced/)
      terminal.press(CTRL_C)
      assert.deepEqual(await terminal.exit(), { code: 0 })
    } finally {
      await close()
    }
  })
})
