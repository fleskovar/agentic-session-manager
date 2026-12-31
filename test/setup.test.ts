import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, globSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { PassThrough } from 'node:stream'
import { after, before, describe, test } from 'node:test'
import { parse, stringify } from 'yaml'
import { ProjectSetup } from '../src/application/project-setup.ts'
import { Terminal } from '../src/entry/terminal.ts'
import { WorkerInterview } from '../src/entry/worker-interview.ts'
import { GuardrailCatalog } from '../src/infrastructure/guardrails/guardrail-catalog.ts'
import { loadProjectConfig, loadSessionType } from '../src/infrastructure/settings.ts'
import { Templates } from '../src/infrastructure/templates.ts'
import { Roster } from '../src/infrastructure/tickets/roster.ts'
import { SquadFile } from '../src/infrastructure/tickets/squad-file.ts'
import { loadWorker } from '../src/infrastructure/tickets/worker-file.ts'
import { TestCommandFinder } from '../src/infrastructure/test-command-finder.ts'
import { startFakeModel, type FakeModel } from './fake-model.ts'
import { initBoard, NO_LPM, runLpm } from './lpm-board.ts'
import { createSessionProject } from './session-project.ts'
import { createFolder, runAgent, sessionFile } from './support.ts'

const TESTS_GUARDRAIL = '.asm/guardrails/tests/guardrail.yml'
const READY_MADE = [
  'bug-fixer', 'developer', 'product-manager', 'senior-developer', 'software-architect', 'supervisor', 'technical-product-manager',
]

/** A project with a board that has these people: RS-1, RS-2 and so on. */
function createBoard(...people: string[]): string {
  const project = createFolder({ 'package.json': '{"scripts":{"test":"true"}}' })
  initBoard(project)
  for (const name of people) runLpm(project, 'new', 'person', name)
  return project
}

/** A terminal that gives one answer to each question. `shown` is the text that a person sees. */
function createTerminal(answers: string[]) {
  const input = new PassThrough()
  const output = new PassThrough()
  let shown = ''
  output.on('data', (data) => {
    shown += data
    if (/(: |\] )$/.test(String(data))) {
      const answer = answers.shift()
      if (answer === undefined) input.end()
      else input.write(`${answer}\n`)
    }
  })
  return { terminal: new Terminal(input, output, true), shown: () => shown }
}

describe('ready-made session types', { concurrency: 4 }, () => {
  let model: FakeModel
  before(async () => { model = await startFakeModel() })
  after(() => model.close())

  test('session templates lists each type in a folder without settings', async () => {
    const { code, stdout, stderr } = await runAgent(createFolder({}), ['session', 'templates'])
    assert.equal(code, 0, stderr)
    assert.deepEqual(stdout.trim().split('\n').map((line) => line.split(' ')[0]), READY_MADE)
    assert.match(stdout, /^developer +opencode\/deepseek-v4\.1-flash +Writes code.* \+python \+typescript \+csharp \+game-dev \+unity$/m)
  })

  test('session add copies the type and its guardrail with the test command of the project', async () => {
    const project = createFolder({ 'pyproject.toml': '' })
    const { code, stderr } = await runAgent(project, ['session', 'add', 'developer+python'])
    assert.equal(code, 0, stderr)
    assert.deepEqual(loadSessionType(project, 'developer').guardrails, ['ticket-start', 'tests', 'ticket-actions', 'ticket-done'])
    assert.match(String(new GuardrailCatalog(project).load(['tests'])[0]?.options.run), /python3 -m pytest/)
  })

  test('session add adds several types, and changes no file that exists', async () => {
    const files = { [sessionFile('developer')]: 'model: a/mine\n', [TESTS_GUARDRAIL]: 'use: command\noptions: { run: mine }\n' }
    const project = createFolder(files)
    const { code, stderr } = await runAgent(project, ['session', 'add', 'developer', 'bug-fixer'])
    assert.equal(code, 0, stderr)
    for (const [path, content] of Object.entries(files)) assert.equal(readFileSync(join(project, path), 'utf8'), content)
    assert.ok(existsSync(join(project, sessionFile('bug-fixer'))))
  })

  test('without a test command and a terminal, session add writes no file and names the option', async () => {
    const project = createFolder({})
    const { code, stderr } = await runAgent(project, ['session', 'add', 'developer'])
    assert.equal(code, 1)
    assert.match(stderr, /--test-command/)
    assert.ok(!existsSync(join(project, '.asm')))
  })

  test('session add prints the kept file of a type that the project has, and the command that starts it', async () => {
    const project = createFolder({ [sessionFile('developer')]: 'model: a/mine\n' })
    const { code, stderr } = await runAgent(project, ['session', 'add', 'developer'])
    assert.equal(code, 0, stderr)
    assert.ok(stderr.includes(`Kept   ${sessionFile('developer')}`), stderr)
    assert.match(stderr, /asm session new developer/)
  })

  test('session add with a flavor prints the kept file too', async () => {
    const project = createFolder({ [sessionFile('developer')]: 'model: a/mine\nflavors: { python: {} }\n' })
    const { stderr } = await runAgent(project, ['session', 'add', 'developer+python'])
    assert.ok(stderr.includes(`Kept   ${sessionFile('developer')}`), stderr)
    assert.match(stderr, /asm session new developer\+python/)
  })

  test('session add without a name and a terminal lists the ready-made types', async () => {
    const project = createFolder({})
    const { code, stderr } = await runAgent(project, ['session', 'add'])
    assert.equal(code, 1)
    assert.ok(stderr.includes(READY_MADE.join(', ')), stderr)
    assert.ok(!existsSync(join(project, '.asm')))
  })

  test('session new uses the changed copy of a ready-made type', async () => {
    const { project, agent, sentText } = createSessionProject(model)
    const added = await agent('session', 'add', 'developer', '--test-command', 'touch checked')
    assert.equal(added.code, 0, added.stderr)
    const { opencode } = parse(readFileSync(join(project, sessionFile('dev')), 'utf8'))
    const copy = join(project, sessionFile('developer'))
    writeFileSync(copy, stringify({ ...parse(readFileSync(copy, 'utf8')), model: 'fake/fake', effort: 'high', apm: [], opencode, instructions: 'CHANGED-COPY' }))
    const { code, stderr } = await agent('session', 'new', 'developer', '--prompt', 'prompt-changed-copy')
    assert.equal(code, 0, stderr)
    assert.match(sentText('prompt-changed-copy'), /CHANGED-COPY/)
    assert.ok(existsSync(join(project, 'checked')), 'the guardrail did not run')
  })

  test('--test-command goes to the guardrail without a change', async () => {
    const project = createFolder({ 'pyproject.toml': '' })
    const command = `make check NAME="a: b" && echo '$& # {x}'`
    const { code, stderr } = await runAgent(project, ['session', 'add', 'developer', '--test-command', command])
    assert.equal(code, 0, stderr)
    assert.equal(new GuardrailCatalog(project).load(['tests'])[0]?.options.run, command)
  })

  test('session new adds a ready-made type that the project does not have, and starts it', async () => {
    const { project, agent, sentText } = createSessionProject(model)
    const { opencode } = parse(readFileSync(join(project, sessionFile('dev')), 'utf8'))
    writeFileSync(join(project, 'fake.yml'), stringify({ model: 'fake/fake', effort: 'high', apm: [], opencode }))
    const { code, stderr } = await agent('session', 'new', 'developer+python', '--prompt', 'prompt-ready-made', '-of', 'fake.yml', '--test-command', 'touch checked')
    assert.equal(code, 0, stderr)
    assert.match(sentText('prompt-ready-made'), /clean-code-python/)
    assert.ok(existsSync(join(project, 'checked')), 'the guardrail did not run')
  })

  test('an unknown name lists the types of the project and the ready-made types', async () => {
    const project = createFolder({ [sessionFile('mine')]: 'model: a/b\n' })
    const { code, stderr } = await runAgent(project, ['session', 'new', 'pyton', '--prompt', 'hi'])
    assert.equal(code, 1)
    assert.match(stderr, /"pyton" does not exist.*developer.*mine/s)
  })

  test('without a name and a terminal, session new names the available types', async () => {
    const { code, stderr } = await runAgent(createFolder({}), ['session', 'new'])
    assert.equal(code, 1)
    assert.match(stderr, /developer, developer\+python/)
  })

  for (const name of ['technical-product-manager', 'product-manager', 'software-architect']) {
    test(`${name} edits documents and the glossary, but no code`, async () => {
      const { project, agent } = createSessionProject(model)
      const { opencode } = parse(readFileSync(join(project, sessionFile('dev')), 'utf8'))
      writeFileSync(join(project, 'fake.yml'), stringify({ model: 'fake/fake', effort: 'high', apm: [], opencode, setup: [] }))
      for (const file of ['docs/adr/0001-x.md', 'GLOSSARY.md', 'src/code.ts']) await agent('session', 'new', name, '--prompt', `WRITE ${file}`, '-of', 'fake.yml')
      assert.ok(existsSync(join(project, 'docs/adr/0001-x.md')), 'the agent cannot write a decision')
      assert.ok(existsSync(join(project, 'GLOSSARY.md')), 'the agent cannot write the glossary')
      assert.ok(!existsSync(join(project, 'src/code.ts')), 'the agent wrote code')
    })
  }

  test('session list names the ready-made types that the project does not have, but not on stdout', async () => {
    const project = createFolder({ [sessionFile('developer')]: 'model: a/mine\n' })
    const { stdout, stderr } = await runAgent(project, ['session', 'list'])
    assert.deepEqual(stdout.trim().split('\n').map((line) => line.trim()), ['developer'])
    assert.ok(stderr.includes(READY_MADE.filter((name) => name !== 'developer').join(', ')), stderr)
    assert.match(stderr, /asm session add/)
  })

  test('the ready-made types have the same keys in the same order, and the same form of instructions', () => {
    const keys = ['description', 'model', 'effort', 'opencode', 'instructions', 'autonomy', 'permission_mode', 'apm', 'apm_commands', 'permissions', 'setup', 'guardrails', 'flavors']
    for (const name of READY_MADE) {
      const settings = parse(readFileSync(join(import.meta.dirname, '../templates', sessionFile(name)), 'utf8'))
      // The supervisor uses the default effort of its model.
      assert.deepEqual(Object.keys(settings), keys.filter((key) => (key !== 'effort' && key !== 'flavors') || settings[key]), name)
      assert.match(settings.instructions, /^You are .*\n(.*\n)*.*\b[Ll]oad the skills? .*\n(.*\n)*In your last message, .*\n$/, name)
    }
  })

  test('each ready-made type is valid together with its guardrails', async () => {
    const project = createFolder({})
    const setup = new ProjectSetup(project, { ask: async () => 'true' })
    for (const { name, flavors } of new Templates().sessionTypes()) {
      await setup.addSessionType(name)
      new GuardrailCatalog(project).load(loadSessionType(project, [name, ...Object.keys(flavors)].join('+')).guardrails)
    }
  })

  test('a project that has its own python-developer still uses that file', async () => {
    const project = createFolder({ [sessionFile('python-developer')]: 'description: Mine\nmodel: a/mine\n' })
    const { stdout, stderr } = await runAgent(project, ['session', 'list'])
    assert.match(stdout, /^python-developer +Mine$/m, stderr)
  })
})

test('the test command fits the files of the project', () => {
  const cases: [Record<string, string>, string][] = [
    [{}, ''],
    [{ 'package.json': '{"scripts":{"test":"x","lint":"x","typecheck":"x","build":"x"}}' }, 'npm run typecheck && npm run lint && npm test'],
    [{ 'package.json': '{"scripts":{"test":"echo \\"Error: no test specified\\" && exit 1"}}' }, ''],
    [{ 'requirements.txt': '' }, '{ python3 -m pytest -q || test $? -eq 5; }'],
    [{ 'pyproject.toml': '[tool.ruff]\n[tool.mypy]\n', '.venv/bin/python': '' }, '.venv/bin/python -m ruff check && .venv/bin/python -m mypy . && { .venv/bin/python -m pytest -q || test $? -eq 5; }'],
    [{ 'pyproject.toml': '', 'uv.lock': '' }, '{ uv run python -m pytest -q || test $? -eq 5; }'],
    [{ 'App.sln': '' }, 'dotnet test'],
    [{ 'package.json': '{"scripts":{"test":"x"}}', 'App.slnx': '' }, 'npm test && dotnet test'],
  ]
  for (const [files, command] of cases) assert.equal(new TestCommandFinder().find(createFolder(files)), command, JSON.stringify(files))
})

test('a Unity project uses the Unity command, not the .NET files that Unity generates', () => {
  const command = new TestCommandFinder().find(createFolder({ 'ProjectSettings/ProjectVersion.txt': '', 'Game.sln': '' }))
  assert.match(command, /^unity test --mode EditMode/)
  assert.doesNotMatch(command, /dotnet/)
})

describe('terminal', () => {
  test('an empty answer selects the suggestion', async () => {
    const { terminal, shown } = createTerminal(['', 'other'])
    assert.equal(await terminal.ask('Command', 'npm test'), 'npm test')
    assert.equal(await terminal.ask('Command', 'npm test'), 'other')
    assert.match(shown(), /Command \[npm test\]: /)
  })

  test('a question without a suggestion repeats until it gets an answer', async () => {
    assert.equal(await createTerminal(['', ' x ']).terminal.ask('Command', ''), 'x')
  })

  test('choose accepts a number or a name, and repeats after a wrong answer', async () => {
    const { terminal, shown } = createTerminal(['3', '0', '2', 'red'])
    assert.equal(await terminal.choose('Colour', ['red', 'blue']), 'blue')
    assert.equal(await terminal.choose('Colour', ['red', 'blue']), 'red')
    assert.match(shown(), /1 +red\n +2 +blue/)
  })

  test('the end of the input stops the command with a message', async () => {
    await assert.rejects(createTerminal([]).terminal.ask('Command', ''), /No answer/)
  })
})

describe('worker files', { concurrency: 4 }, () => {
  test('worker new writes each key with a comment and placeholders', async () => {
    const project = createFolder({})
    const { code, stderr } = await runAgent(project, ['worker', 'new', 'nightly'])
    assert.equal(code, 0, stderr)
    const text = readFileSync(join(project, '.asm/workers/nightly.yml'), 'utf8')
    for (const key of ['session_type: SESSION_TYPE', 'identity: ID_OF_AGENT', 'commit', 'poll_interval', 'idle_timeout', 'ticket_timeout', 'max_cost', 'max_turns']) {
      assert.match(text, new RegExp(`^${key}.*#`, 'm'))
    }
    assert.match(text, /to: ID_OF_HELPER/)
  })

  test('worker new stops when the file exists, and does not change it', async () => {
    const project = createFolder({ '.asm/workers/nightly.yml': 'mine' })
    for (const options of [[], ['-i']]) {
      const { code, stderr } = await runAgent(project, ['worker', 'new', 'nightly', ...options])
      assert.equal(code, 1)
      assert.match(stderr, /nightly\.yml exists/)
    }
    assert.equal(readFileSync(join(project, '.asm/workers/nightly.yml'), 'utf8'), 'mine')
  })

  test('a worker name cannot leave the workers folder', async () => {
    const project = createFolder({})
    const { code } = await runAgent(project, ['worker', 'new', '../../outside'])
    assert.equal(code, 1)
    assert.ok(!existsSync(join(project, 'outside.yml')))
  })

  test('the interactive mode needs a terminal', { skip: NO_LPM }, async () => {
    const { code, stderr } = await runAgent(createBoard('Bot'), ['worker', 'new', 'nightly', '-i'])
    assert.equal(code, 1)
    assert.match(stderr, /terminal/)
  })

  test('the interactive mode without a board names the command that creates one', async () => {
    const { code, stderr } = await runAgent(createFolder({}), ['worker', 'new', 'nightly', '-i'])
    assert.equal(code, 1)
    assert.match(stderr, /lpm init/)
  })

  const interview = async (answers: string[]) => {
    const members = [{ id: 'RS-1', name: 'Ana' }, { id: 'RS-2', name: 'Bot' }, { id: 'RS-3', name: 'Senior' }]
    return new WorkerInterview(createTerminal(answers).terminal, members, ['developer', 'supervisor']).run()
  }

  test('the answers become ids and settings', async () => {
    // Session type, agent, helper (the agent itself is not in the list), kind of helper, help ticket, cost limit.
    assert.deepEqual(await interview(['developer', '2', '3', 'agent', 'y', '25']), {
      session_type: 'developer', identity: 'RS-2', escalate: { to: 'RS-3', kind: 'agent', support_ticket: true }, max_cost: 25,
    })
  })

  test('a helper and a cost limit are not necessary', async () => {
    assert.deepEqual(await interview(['2', '2', '1', '0']), { session_type: 'supervisor', identity: 'RS-2', escalate: undefined, max_cost: undefined })
  })

  test('a board without people stops the interview and names the command that adds one', async () => {
    await assert.rejects(new WorkerInterview(createTerminal([]).terminal, [], ['developer']).run(), /lpm new person/)
  })

  test('a cost limit that is not a number gets the question again', async () => {
    assert.equal((await interview(['1', '2', '1', 'much', '-3', '7.5'])).max_cost, 7.5)
  })

  test('the answers make a valid worker file, and the comments stay', () => {
    const project = createFolder({})
    const setup = new ProjectSetup(project, { ask: async () => 'true' })
    setup.addWorker('senior', { session_type: 'developer', identity: 'RS-2', escalate: { to: 'RS-3', kind: 'agent', support_ticket: true }, max_cost: 25 })
    setup.addWorker('simple', { session_type: 'developer', identity: 'RS-2' })
    const senior = loadWorker(project, 'senior')
    assert.deepEqual([senior.session_type, senior.identity, senior.escalate, senior.max_cost, senior.max_turns], ['developer', 'RS-2', { to: 'RS-3', kind: 'agent', support_ticket: true }, 25, 3])
    const simple = loadWorker(project, 'simple')
    assert.deepEqual([simple.escalate, simple.max_cost], [undefined, undefined])
    assert.match(readFileSync(join(project, '.asm/workers/senior.yml'), 'utf8'), /^identity: RS-2 +# the id/m)
  })

  test('the roster has the ids and the names of the board, and adds only a person that it does not have', { skip: NO_LPM }, () => {
    const roster = new Roster(createBoard('Ana', 'Bot'))
    assert.deepEqual(roster.members(), [{ id: 'RS-1', name: 'Ana' }, { id: 'RS-2', name: 'Bot' }])
    assert.deepEqual(roster.findOrAdd('Bot', 'code'), { id: 'RS-2', name: 'Bot' })
    assert.deepEqual(roster.findOrAdd('Supervisor', 'reviews'), { id: 'RS-3', name: 'Supervisor' })
    assert.equal(roster.members().length, 3)
  })
})

describe('squad new', { concurrency: 4, skip: NO_LPM }, () => {
  const settingsFiles = (project: string) => Object.fromEntries(globSync('.asm/**/*.yml', { cwd: project }).sort().map((file) => [file, readFileSync(join(project, file), 'utf8')]))

  const agentsOf = (project: string, squad = 'shop') => {
    const file = new SquadFile(project, squad, project)
    return Object.fromEntries(Object.entries(file.squad.agents).map(([name, { role, session_type, escalate, commit, max_cost, ticket_timeout }]) =>
      [name, [role, session_type, escalate, commit, max_cost, ticket_timeout / 60_000]]))
  }

  test('squad new creates the squad file, the session types, the guardrails and the members of the board, and no worker file', async () => {
    const project = createBoard()
    const { code, stdout, stderr } = await runAgent(project, ['squad', 'new', 'shop', 'developer+python', 'developer+csharp'])
    assert.equal(code, 0, stderr)
    assert.deepEqual(agentsOf(project), {
      'python-developer': ['Python Developer', 'developer+python', 'senior-developer', true, 10, 60],
      'csharp-developer': ['C# Developer', 'developer+csharp', 'senior-developer', true, 10, 60],
      'senior-developer': ['Senior Developer', 'senior-developer+python+csharp', 'supervisor', true, undefined, 90],
      troubleshooter: [undefined, 'bug-fixer+python+csharp', 'senior-developer', true, undefined, 90],
      'product-manager': ['Product Manager', 'technical-product-manager', 'Human Supervisor', true, undefined, 60],
      supervisor: [undefined, 'supervisor', 'Human Supervisor', false, 40, 30],
    })
    assert.deepEqual(new Roster(project).members().map(({ name }) => name).sort(), ['Human Supervisor', 'csharp-developer', 'product-manager', 'python-developer', 'senior-developer', 'supervisor', 'troubleshooter'])
    for (const role of ['Python Developer', 'C# Developer', 'Senior Developer', 'Product Manager']) assert.equal(new Roster(project).kindOf(role), 'role')
    for (const type of ['developer', 'senior-developer', 'bug-fixer', 'technical-product-manager', 'supervisor']) new GuardrailCatalog(project).load(loadSessionType(project, type).guardrails)
    assert.deepEqual(loadProjectConfig(project).worktree.run, [])
    assert.ok(!existsSync(join(project, '.asm/workers')))
    assert.match(stdout, /asm squad up shop/)
  })

  test('Q9: each agent uses the branch of the feature, and only a ticket with failing tests has no guardrail "tests"', async () => {
    const project = createBoard()
    await runAgent(project, ['squad', 'new', 'shop', 'developer'])
    const { agents } = new SquadFile(project, 'shop', project).squad
    for (const [name, { provider }] of Object.entries(agents)) {
      assert.deepEqual(provider.options, { feature_branches: true }, name)
      assert.deepEqual(provider.command.slice(-2), ['provider', 'lpm'], name)
    }
    const { guardrails } = loadSessionType(project, 'senior-developer')
    assert.ok(guardrails.includes('tests'))
    assert.deepEqual(agents['senior-developer']?.route, [{ when: { type: 'test' }, set: { guardrails: guardrails.filter((name) => name !== 'tests') } }])
  })

  test('Q9: a session type of an earlier version stops the command before it changes the project', async () => {
    const project = createBoard()
    const file = join(project, sessionFile('supervisor'))
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, 'model: a/b\nsetup: [git reset --quiet --hard origin/main]\n')
    const before = settingsFiles(project)
    const { code, stderr } = await runAgent(project, ['squad', 'new', 'shop', 'developer'])
    assert.equal(code, 1)
    assert.match(stderr, /"supervisor"[^]*local main/)
    assert.deepEqual(settingsFiles(project), before)
  })

  test('the squad file explains each key that it uses', async () => {
    const project = createBoard()
    await runAgent(project, ['squad', 'new', 'shop', 'developer+python'])
    const text = readFileSync(join(project, '.asm/squads/shop.squad.yml'), 'utf8')
    const { agents } = parse(text) as { agents: Record<string, object> }
    for (const key of new Set(Object.values(agents).flatMap((agent) => Object.keys(agent)))) assert.match(text, new RegExp(`^# ${key}: `, 'm'))
    assert.match(text, /"asm squad up shop"/)
    // A YAML anchor is difficult to read and to change.
    assert.doesNotMatch(text, /[&*]a\d/)
  })

  test('squad new stops when the squad exists, and changes nothing', async () => {
    const project = createBoard('Ana')
    await runAgent(project, ['squad', 'new', 'shop', 'developer'])
    const before = [settingsFiles(project), new Roster(project).members()]
    const { code, stderr } = await runAgent(project, ['squad', 'new', 'shop', 'developer+python'])
    assert.equal(code, 1)
    assert.match(stderr, /shop\.squad\.yml/)
    assert.deepEqual([settingsFiles(project), new Roster(project).members()], before)
  })

  test('developers with the same flavors get a number and share one role', async () => {
    const project = createBoard()
    const { code, stderr } = await runAgent(project, ['squad', 'new', 'shop', 'developer+csharp+game-dev', 'developer', 'developer+csharp+game-dev'])
    assert.equal(code, 0, stderr)
    const agents = agentsOf(project)
    for (const name of ['csharp-game-dev-developer-1', 'csharp-game-dev-developer-2']) assert.deepEqual(agents[name]?.slice(0, 2), ['C# Game Dev Developer', 'developer+csharp+game-dev'])
    // The board does not distinguish "developer" and "Developer", so this agent has no role.
    assert.deepEqual(agents.developer?.slice(0, 2), [undefined, 'developer'])
  })

  test('the senior developer of a squad gets only the flavors that its session type has', async () => {
    const project = createBoard()
    const type = (flavors: string) => `model: a/b\nflavors: { ${flavors} }\n`
    for (const [name, flavors] of [['developer', 'ada: {}, rust: {}'], ['senior-developer', 'rust: {}']] as const) {
      const file = join(project, sessionFile(name))
      mkdirSync(dirname(file), { recursive: true })
      writeFileSync(file, type(flavors))
    }
    const { code, stderr } = await runAgent(project, ['squad', 'new', 'shop', 'developer+ada', 'developer+rust'])
    assert.equal(code, 0, stderr)
    assert.equal(agentsOf(project)['senior-developer']?.[1], 'senior-developer+rust')
  })

  test('--board writes the key in the squad file and adds the members to that board', async () => {
    const [project, other] = [createBoard('Ana'), createBoard()]
    const { code, stderr } = await runAgent(project, ['squad', 'new', 'shop', 'developer', '--board', other])
    assert.equal(code, 0, stderr)
    assert.equal((parse(readFileSync(join(project, '.asm/squads/shop.squad.yml'), 'utf8')) as { board?: string }).board, other)
    assert.deepEqual(new Roster(project).members().map(({ name }) => name), ['Ana'])
    assert.ok(new Roster(other).members().some(({ name }) => name === 'developer'))
    const wrong = await runAgent(project, ['run', 'shop/developer', '--board', other])
    assert.equal(wrong.code, 1)
    assert.match(wrong.stderr, /--board.*squad new/)
  })

  test('--person selects the person who decides', async () => {
    const project = createBoard('Ana')
    const { code, stderr } = await runAgent(project, ['squad', 'new', 'shop', 'developer', '--person', 'RS-1'])
    assert.equal(code, 0, stderr)
    assert.equal(agentsOf(project).supervisor?.[2], 'Ana')
    assert.ok(!new Roster(project).members().some(({ name }) => name === 'Human Supervisor'))
  })

  test('without a board, squad new writes no file and names the command that creates one', async () => {
    const project = createFolder({ 'package.json': '{"scripts":{"test":"true"}}' })
    const { code, stderr } = await runAgent(project, ['squad', 'new', 'shop', 'developer'])
    assert.equal(code, 1)
    assert.match(stderr, /lpm init/)
    assert.ok(!existsSync(join(project, '.asm')))
  })

  test('a wrong developer or person stops the command before it changes the project or the board', async () => {
    const project = createBoard('Ana')
    for (const [args, message] of [[['developer', 'pyton'], /"pyton" does not exist/], [['developer', 'developer+pyton'], /no flavor "pyton"/], [['supervisor+python'], /supervisor/], [['supervisor'], /supervisor/], [['developer', '--person', 'RS-9'], /RS-9/], [[], /developer, developer\+python/]] as [string[], RegExp][]) {
      const { code, stderr } = await runAgent(project, ['squad', 'new', 'shop', ...args])
      assert.equal(code, 1)
      assert.match(stderr, message)
    }
    assert.ok(!existsSync(join(project, '.asm')))
    assert.equal(new Roster(project).members().length, 1)
  })

  test('squad new without a valid name explains the form of the command', async () => {
    const project = createBoard()
    for (const args of [[], ['developer+python'], ['../shop', 'developer']]) {
      const { code, stderr } = await runAgent(project, ['squad', 'new', ...args])
      assert.equal(code, 1)
      assert.match(stderr, /asm squad new <name>/)
    }
    assert.ok(!existsSync(join(project, '.asm')))
  })

  test('a new worktree gets a link to the dependencies that git ignores', async () => {
    const project = createBoard()
    execFileSync('git', ['init', '--quiet', project])
    for (const [file, text] of [['.gitignore', '.venv/\nnode_modules\n'], ['.venv/bin/python', '']] as const) {
      execFileSync('mkdir', ['-p', join(project, '.venv/bin')])
      writeFileSync(join(project, file), text)
    }
    await runAgent(project, ['squad', 'new', 'shop', 'developer'])
    assert.deepEqual(loadProjectConfig(project).worktree.link, ['.venv'])
  })
})
