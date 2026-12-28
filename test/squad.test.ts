import { findBoardPaths, findIssue, loadBoard } from 'light-plan'
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { cpSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { after, before, describe, test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { SquadRunner } from '../src/application/squad-runner.ts'
import { SquadFile } from '../src/infrastructure/tickets/squad-file.ts'
import { Roster } from '../src/infrastructure/tickets/roster.ts'
import { startFakeModel, type FakeModel } from './fake-model.ts'
import { createSessionProject } from './session-project.ts'
import { createFolder, sessionFile } from './support.ts'

const ROOT = join(import.meta.dirname, '..')
const LPM_HOME = createFolder({})
const SQUAD = '.asm/squads/shop.squad.yml'

function runLpm(project: string, ...args: string[]): string {
  return execFileSync(join(ROOT, 'node_modules/.bin/lpm'), args, { cwd: project, env: { ...process.env, LPM_HOME }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
}

/** A board with the person "Ana" (RS-1) and an empty feature T-3. */
function createBoardTemplate(): string {
  const project = createFolder({})
  const lpm = (...args: string[]) => runLpm(project, ...args)
  lpm('init', '--template', 'scrum', '--prefix', 'T', '--local', '--no-omni', '--no-git')
  lpm('new', 'person', 'Ana')
  lpm('new', 'program', 'Program')
  lpm('new', 'epic', 'Epic', '--parent', 'T-1')
  lpm('new', 'feature', 'Feature', '--parent', 'T-2')
  return join(project, '.lpm')
}

const TEMPLATE = createBoardTemplate()

function addBoard(project: string): string {
  cpSync(TEMPLATE, join(project, '.lpm'), { recursive: true })
  return project
}

function createProject(squad: string): string {
  return addBoard(createFolder({ [sessionFile('dev')]: 'model: a/b\nflavors: { python: {} }\n', [SQUAD]: squad }))
}

const loadSquad = (project: string) => new SquadFile(project, 'shop', project)

const TWO_AGENTS = `description: Builds the shop
agents:
  ada: { role: Python Developer, description: Writes the parser, session_type: dev+python, escalate: grace, max_cost: 5 }
  grace: { session_type: dev, escalate: Ana, ticket_timeout: 90m, commit: false }
`

describe('squad file', () => {
  test('an agent becomes a worker with the id of the board, its helper and the limits of a squad', () => {
    const project = createProject(TWO_AGENTS)
    const squad = loadSquad(project)
    new SquadRunner(squad).join()
    const [ada, grace] = [squad.worker('ada'), squad.worker('grace')]
    const pick = ({ session_type, identity, escalate, max_cost, max_turns, idle_timeout, ticket_timeout, commit }: typeof ada) =>
      ({ session_type, identity, escalate, max_cost, max_turns, idle_timeout, ticket_timeout, commit })
    assert.deepEqual(pick(ada), {
      session_type: 'dev+python', identity: 'RS-2', escalate: { to: 'RS-4', kind: 'agent', support_ticket: true },
      max_cost: 5, max_turns: 3, idle_timeout: 8 * 3_600_000, ticket_timeout: 60 * 60_000, commit: true,
    })
    assert.deepEqual(pick(grace), {
      session_type: 'dev', identity: 'RS-4', escalate: { to: 'RS-1', kind: 'person', support_ticket: false },
      max_cost: undefined, max_turns: 3, idle_timeout: 8 * 3_600_000, ticket_timeout: 90 * 60_000, commit: false,
    })
  })

  test('A5: the autonomy of an agent has priority over the autonomy of the squad', () => {
    const load = (text: string) => {
      const squad = loadSquad(createProject(text))
      new SquadRunner(squad).join()
      return ['ada', 'grace'].map((agent) => squad.worker(agent).autonomy)
    }
    const agents = 'agents:\n  ada: { session_type: dev, autonomy: ask }\n  grace: { session_type: dev }\n'
    assert.deepEqual(load(`autonomy: auto\n${agents}`), ['ask', 'auto'])
    // Without the key, the session type decides.
    assert.deepEqual(load(agents), ['ask', undefined])
  })

  test('the squad joins the board with its roles, and a second time changes nothing', () => {
    const project = createProject(TWO_AGENTS)
    const join = () => {
      new SquadRunner(loadSquad(project)).join()
      return loadBoard(findBoardPaths(project)!).resources.map(({ id, title, type, covers, attributes }) => [id, title, type, covers, attributes.discipline ?? null])
    }
    const expected = [
      ['RS-1', 'Ana', 'person', [], null],
      ['RS-2', 'ada', 'person', ['RS-3'], 'Writes the parser'],
      ['RS-3', 'Python Developer', 'role', [], null],
      ['RS-4', 'grace', 'person', [], null],
    ]
    assert.deepEqual(join(), expected)
    assert.deepEqual(join(), expected)
  })

  test('an agent that is on the board already gets the role of the file', () => {
    const project = createProject('agents: { Ana: { role: Reviewer, session_type: dev } }\n')
    new SquadRunner(loadSquad(project)).join()
    assert.deepEqual(loadBoard(findBoardPaths(project)!).resources.map(({ title, covers }) => [title, covers]), [['Ana', ['RS-2']], ['Reviewer', []]])
  })

  // lpm itself finds "Adaline" when it looks for "ada", and "Python Developer" when it looks for "python-developer".
  test('an agent never uses a person or a role with a similar name', () => {
    const project = createProject('agents: { ada: { role: Ada Tester, session_type: dev }, ada-tester: { session_type: dev } }\n')
    runLpm(project, 'new', 'person', 'Adaline')
    new SquadRunner(loadSquad(project)).join()
    assert.deepEqual(loadBoard(findBoardPaths(project)!).resources.map(({ title, type, covers }) => [title, type, covers]), [
      ['Ana', 'person', []], ['Adaline', 'person', []], ['ada', 'person', ['RS-4']], ['Ada Tester', 'role', []], ['ada-tester', 'person', []],
    ])
  })

  test('a mistake in the file stops the command, and the message names the place', () => {
    const cases: [string, RegExp][] = [
      ['agents: {}', /shop\.squad\.yml.*agents.*at least one agent/s],
      ['agents: { ada: { session_type: dev, modle: x } }', /shop\.squad\.yml.*agents\.ada.*modle/s],
      ['agents: { ada: { session_type: dev, identity: RS-1 } }', /agents\.ada.*identity/s],
      ['agents: { "a/b": { session_type: dev } }', /letters, digits/],
      ['agents: { "-a": { session_type: dev } }', /letters, digits/],
      ['agents: { ada: { session_type: dov } }', /agents\.ada\.session_type.*"dov" does not exist.*dev/s],
      ['agents: { ada: { session_type: dev+rust } }', /agents\.ada\.session_type.*no flavor "rust".*python/s],
      ['agents: { ada: { session_type: dev, escalate: Grace } }', /agents\.ada\.escalate.*"Grace".*ada.*Ana/s],
      ['agents: { ada: { session_type: dev, escalate: ada } }', /agents\.ada\.escalate.*itself/s],
      // The board does not distinguish these names, so nobody could assign a ticket to them.
      ['agents: { lead: { session_type: dev, role: Lead } }', /agents\.lead\.role.*"Lead"/s],
      ['agents: { ada: { session_type: dev, role: ANA } }', /agents\.ada\.role.*"ANA".*person/s],
      ['agents: { tester: { session_type: dev } }', /agents\.tester: .*role.*"tester"/s],
    ]
    const project = createProject('')
    runLpm(project, 'new', 'role', 'Tester')
    const members = new Roster(project).members()
    for (const [text, message] of cases) {
      writeFileSync(join(project, SQUAD), `${text}\n`)
      assert.throws(() => loadSquad(project), message, text)
    }
    assert.deepEqual(new Roster(project).members(), members)
  })

  test('a squad uses the board that its file names, and a worker of the squad gets the same board', () => {
    const [project, other] = [createProject(''), addBoard(createFolder({}))]
    writeFileSync(join(project, SQUAD), `board: ${other}\n${TWO_AGENTS}`)
    const squad = loadSquad(project)
    new SquadRunner(squad).join()
    assert.equal(squad.worker('ada').board, other)
    assert.deepEqual([project, other].map((folder) => new Roster(folder).members().map(({ name }) => name)), [['Ana'], ['Ana', 'ada', 'grace']])
  })

  test('a squad has one board, so a session type cannot name a different one', () => {
    const project = createProject('agents: { ada: { session_type: dev } }\n')
    writeFileSync(join(project, sessionFile('dev')), 'model: a/b\nboard: ../plan\n')
    assert.throws(() => loadSquad(project), /agents\.ada\.session_type.*"\.\.\/plan".*"board"/s)
  })

  test('an unknown squad lists the squads of the project, and a name cannot leave the folder', () => {
    const project = createProject(TWO_AGENTS)
    for (const name of ['shpo', '../../outside']) assert.throws(() => new SquadFile(project, name, project), /does not exist.*shop/s)
  })

  test('the members of the board are persons, not roles', () => {
    const project = createProject('')
    runLpm(project, 'new', 'role', 'Tester')
    assert.deepEqual(new Roster(project).members(), [{ id: 'RS-1', name: 'Ana' }])
  })
})

describe('squad up', { concurrency: 4 }, () => {
  let model: FakeModel
  before(async () => { model = await startFakeModel() })
  after(() => model.close())

  /** A git project with a board, and with tickets that contain a command for the scripted model. */
  function createSquad(squad: string, tickets: Record<string, [assignee: string, command: string]>, settings = '') {
    const base = createSessionProject(model, { settings, files: { '.gitignore': '.lpm\n', [SQUAD]: squad } })
    const { project, git, env, agent } = base
    Object.assign(env, { LPM_HOME })
    addBoard(project)
    new SquadRunner(loadSquad(project)).join()
    for (const [title, [assignee, command]] of Object.entries(tickets)) {
      const file = join(createFolder({ 'body.md': `RUN ${command}\n` }), 'body.md')
      const id = /T-\d+/.exec(runLpm(project, 'new', 'user_story', title, '--parent', 'T-3', '--status', 'ready', '--assignee', assignee))?.[0]
      runLpm(project, 'set', id!, '--body-file', file)
    }
    git('add', '--all')
    git('commit', '--quiet', '--message', 'start')
    const issue = (id: string) => findIssue(loadBoard(findBoardPaths(project)!), id)!
    const worktree = (name: string) => join(dirname(project), `${basename(project)}-worktrees`, name)
    return { ...base, agent, issue, worktree }
  }

  const SHORT = 'poll_interval: 1s, idle_timeout: 2s'

  test('the agents of one role work at the same time, each in its own worktree, and the output names the agent', async () => {
    const shared = createFolder({})
    // Each command waits for the other one, so the tickets need two agents at the same time.
    const command = (own: string, other: string) => `touch ${shared}/${own}; until [ -e ${shared}/${other} ]; do sleep 0.2; done; echo $LPM_USER > ${own}.txt`
    const { agent, issue, git, worktree } = createSquad(
      `agents:\n  ada: { role: Builder, session_type: dev, ${SHORT}, ticket_timeout: 40s }\n  bob: { role: Builder, session_type: dev, ${SHORT}, ticket_timeout: 40s }\n`,
      { First: ['Builder', command('first', 'second')], Second: ['Builder', command('second', 'first')] },
    )
    const { code, stdout, stderr } = await agent('squad', 'up', 'shop')
    assert.equal(code, 0, stderr)
    assert.deepEqual(['T-4', 'T-5'].map((id) => issue(id).status), ['done', 'done'])
    assert.deepEqual(['T-4', 'T-5'].map((id) => issue(id).assignee).sort(), ['RS-2', 'RS-4'])
    for (const [name, id] of [['ada', 'RS-2'], ['bob', 'RS-4']] as const) {
      const [ticket] = git('log', '--format=%s', '-1', name).split(':')
      const file = ticket === 'T-4' ? 'first.txt' : 'second.txt'
      assert.equal(readFileSync(join(worktree(name), file), 'utf8').trim(), id, 'the agent does not use its own identity')
      assert.match(stderr, new RegExp(`^${name} \\| \\[worker\\] ${ticket}: complete`, 'm'))
    }
    for (const line of (stdout + stderr).split('\n').filter((text) => text.includes('[worker]'))) assert.match(line, /^(ada|bob) \| /)
  })

  test('with a name, only that agent starts, and its flavors apply', async () => {
    const { agent, worktree } = createSquad(
      `agents:\n  ada: { session_type: dev+first, ${SHORT} }\n  bob: { session_type: dev, ${SHORT} }\n`,
      { First: ['ada', 'cat flavor.txt > copy.txt'] },
      'flavors: { first: { setup: ["echo flavor > flavor.txt"] } }\n',
    )
    const { code, stderr } = await agent('squad', 'up', 'shop', 'ada')
    assert.equal(code, 0, stderr)
    assert.equal(readFileSync(join(worktree('ada'), 'copy.txt'), 'utf8'), 'flavor\n')
    assert.ok(!existsSync(worktree('bob')))
  })

  test('asm run <squad>/<agent> runs one agent in the present folder', async () => {
    const { project, agent, issue } = createSquad(`agents:\n  ada: { session_type: dev, ${SHORT} }\n`, { First: ['ada', 'echo $LPM_USER > user.txt'] })
    const { code, stderr } = await agent('run', 'shop/ada')
    assert.equal(code, 0, stderr)
    assert.equal(issue('T-4').status, 'done')
    assert.equal(readFileSync(join(project, 'user.txt'), 'utf8').trim(), 'RS-2')
  })

  test('an agent that needs help gets a help ticket for its helper, and the helper does it', async () => {
    const { project, agent, issue } = createSquad(
      `agents:\n  ada: { session_type: dev, escalate: grace, ${SHORT} }\n  grace: { role: Senior, session_type: dev, ${SHORT} }\n`,
      { First: ['ada', 'true'] },
    )
    runLpm(project, 'set', 'T-4', '--body-file', join(createFolder({ 'body.md': 'HELP which format\n' }), 'body.md'))
    const { code, stderr } = await agent('squad', 'up', 'shop', 'ada')
    assert.equal(code, 0, stderr)
    const { title, assignee } = issue('T-5')
    assert.deepEqual([title, assignee, issue('T-4').depends_on], ['Help with T-4: First', 'RS-3', ['T-5']])
  })

  // Git gives the worktree its own copy of the board.
  test('with a board that git tracks, the agent and the worker use the board of the main checkout', async () => {
    const { project, git, agent, issue, worktree } = createSquad(
      `agents:\n  ada: { session_type: dev, ${SHORT} }\n`,
      { First: ['ada', `${join(ROOT, 'node_modules/.bin/lpm')} comment T-4 FROM-THE-AGENT; echo $LPM_BOARD_PATH > board.txt`] },
    )
    git('add', '--force', '.lpm')
    git('commit', '--quiet', '--message', 'board')
    const { code, stderr } = await agent('squad', 'up', 'shop')
    assert.equal(code, 0, stderr)
    assert.equal(readFileSync(join(worktree('ada'), 'board.txt'), 'utf8').trim(), join(project, '.lpm'))
    assert.equal(issue('T-4').status, 'done')
    assert.match(runLpm(project, 'comment', 'T-4', '--list'), /FROM-THE-AGENT/)
    assert.equal(git('-C', worktree('ada'), 'status', '--short'), '', 'the agent changed the copy of the board')
  })

  test('with a board outside the project, a squad and a session use that board', async () => {
    const other = addBoard(createFolder({}))
    const { project, agent, run, worktree } = createSquad(`agents:\n  ada: { session_type: dev, ${SHORT} }\n`, {})
    runLpm(other, 'new', 'person', 'ada')
    const id = /T-\d+/.exec(runLpm(other, 'new', 'user_story', 'Far', '--parent', 'T-3', '--status', 'ready', '--assignee', 'ada'))![0]
    runLpm(other, 'set', id, '--body-file', join(createFolder({ 'body.md': 'RUN echo $LPM_BOARD_PATH > board.txt\n' }), 'body.md'))
    writeFileSync(join(project, SQUAD), `board: ${other}\nagents:\n  ada: { session_type: dev, ${SHORT} }\n`)
    const { code, stderr } = await agent('squad', 'up', 'shop')
    assert.equal(code, 0, stderr)
    assert.equal(readFileSync(join(worktree('ada'), 'board.txt'), 'utf8').trim(), join(other, '.lpm'))
    assert.equal(findIssue(loadBoard(findBoardPaths(other)!), id)!.status, 'done')

    const file = join(project, sessionFile('dev'))
    writeFileSync(file, `board: ${other}\nsetup: ["echo $LPM_BOARD_PATH > setup.txt"]\n${readFileSync(file, 'utf8')}`)
    const session = await run('RUN echo $LPM_BOARD_PATH > session.txt')
    assert.equal(session.code, 0, session.stderr)
    for (const name of ['setup.txt', 'session.txt']) assert.equal(readFileSync(join(project, name), 'utf8').trim(), join(other, '.lpm'), name)
  })

  test('one agent that stops with an error does not stop the others, and the command fails', async () => {
    const { agent, issue } = createSquad(
      `agents:\n  ada: { session_type: dev+broken, ${SHORT} }\n  bob: { session_type: dev, ${SHORT} }\n`,
      { First: ['ada', 'true'], Second: ['bob', 'sleep 3; echo two > two.txt'] },
      'flavors: { broken: { setup: ["exit 3"] } }\n',
    )
    const { code, stderr } = await agent('squad', 'up', 'shop')
    assert.equal(code, 1)
    assert.match(stderr, /^ada \| .*exit code 1/m)
    assert.deepEqual([issue('T-4').status, issue('T-5').status], ['ready', 'done'])
  })

  test('an interrupt stops all agents, and each one saves its changes and returns its ticket', async () => {
    const { project, env, git, issue, worktree } = createSquad(
      `agents:\n  ada: { session_type: dev, ${SHORT} }\n  bob: { session_type: dev, ${SHORT} }\n`,
      { First: ['ada', 'echo part > part.txt; sleep 30'], Second: ['bob', 'echo part > part.txt; sleep 30'] },
    )
    const child = spawn(process.execPath, [join(ROOT, 'src/entry/cli.ts'), 'squad', 'up', 'shop'], { cwd: project, env: { ...process.env, ...env }, stdio: 'ignore' })
    const ended = new Promise((resolve) => child.once('exit', resolve))
    while (!['ada', 'bob'].every((name) => existsSync(join(worktree(name), 'part.txt')))) await sleep(100)
    child.kill('SIGINT')
    assert.equal(await ended, 0)
    assert.deepEqual([issue('T-4').status, issue('T-5').status], ['ready', 'ready'])
    for (const id of ['T-4', 'T-5']) assert.equal(git('show', `agent/${id}-attempt-1:part.txt`), 'part\n')
  })

  test('a wrong file or agent starts no agent and creates no worktree', async () => {
    const { project, agent, worktree } = createSquad(`agents:\n  ada: { session_type: dev, ${SHORT} }\n`, {})
    const unknown = await agent('squad', 'up', 'shop', 'bob')
    assert.equal(unknown.code, 1)
    assert.match(unknown.stderr, /"bob".*ada/)
    writeFileSync(join(project, SQUAD), 'agents: { ada: { session_type: dev }, bob: { session_type: dov } }\n')
    const invalid = await agent('squad', 'up', 'shop')
    assert.equal(invalid.code, 1)
    assert.match(invalid.stderr, /agents\.bob\.session_type/)
    assert.ok(!existsSync(worktree('ada')))
  })
})
