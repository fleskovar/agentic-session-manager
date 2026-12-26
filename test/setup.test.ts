import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { after, before, describe, test } from 'node:test'
import { parse, stringify } from 'yaml'
import { ProjectSetup } from '../src/application/project-setup.ts'
import { Terminal } from '../src/entry/terminal.ts'
import { WorkerInterview } from '../src/entry/worker-interview.ts'
import { loadGuardrails } from '../src/infrastructure/guardrails/config.ts'
import { loadSessionType } from '../src/infrastructure/settings.ts'
import { Templates } from '../src/infrastructure/templates.ts'
import { Roster } from '../src/infrastructure/tickets/roster.ts'
import { loadWorker } from '../src/infrastructure/tickets/worker-file.ts'
import { TestCommandFinder } from '../src/infrastructure/test-command-finder.ts'
import { startFakeModel, type FakeModel } from './fake-model.ts'
import { createSessionProject } from './session-project.ts'
import { createFolder, runAgent, sessionFile } from './support.ts'

const TESTS_GUARDRAIL = '.agent_sessions/guardrails/tests/guardrail.yml'
const READY_MADE = [
  'bug-fixer', 'csharp-developer', 'developer', 'product-manager', 'python-developer',
  'senior-developer', 'software-architect', 'supervisor', 'typescript-developer', 'unity-developer',
]

const LPM_HOME = createFolder({})

/** A project with a board that has these people: RS-1, RS-2 and so on. */
function createBoard(...people: string[]): string {
  const project = createFolder({ 'package.json': '{"scripts":{"test":"true"}}' })
  const lpm = (...args: string[]) => execFileSync(join(import.meta.dirname, '../node_modules/.bin/lpm'), args, { cwd: project, env: { ...process.env, LPM_HOME }, stdio: ['ignore', 'ignore', 'pipe'] })
  lpm('init', '--template', 'scrum', '--prefix', 'T', '--local', '--no-omni', '--no-git')
  for (const name of people) lpm('new', 'person', name)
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
    assert.match(stdout, /python-developer +opencode\/deepseek-v4\.1-flash +Writes Python code/)
  })

  test('session add copies the type and its guardrail with the test command of the project', async () => {
    const project = createFolder({ 'pyproject.toml': '' })
    const { code, stderr } = await runAgent(project, ['session', 'add', 'python-developer'])
    assert.equal(code, 0, stderr)
    assert.deepEqual(loadSessionType(project, 'python-developer').guardrails, ['tests'])
    assert.match(String(loadGuardrails(project, ['tests'])[0]?.options.run), /python3 -m pytest/)
  })

  test('session add adds several types, and changes no file that exists', async () => {
    const files = { [sessionFile('developer')]: 'model: a/mine\n', [TESTS_GUARDRAIL]: 'use: command\noptions: { run: mine }\n' }
    const project = createFolder(files)
    const { code, stderr } = await runAgent(project, ['session', 'add', 'developer', 'csharp-developer'])
    assert.equal(code, 0, stderr)
    for (const [path, content] of Object.entries(files)) assert.equal(readFileSync(join(project, path), 'utf8'), content)
    assert.ok(existsSync(join(project, sessionFile('csharp-developer'))))
  })

  test('without a test command and a terminal, session add writes no file and names the option', async () => {
    const project = createFolder({})
    const { code, stderr } = await runAgent(project, ['session', 'add', 'python-developer'])
    assert.equal(code, 1)
    assert.match(stderr, /--test-command/)
    assert.ok(!existsSync(join(project, '.agent_sessions')))
  })

  test('--test-command goes to the guardrail without a change', async () => {
    const project = createFolder({ 'pyproject.toml': '' })
    const command = `make check NAME="a: b" && echo '$& # {x}'`
    const { code, stderr } = await runAgent(project, ['session', 'add', 'developer', '--test-command', command])
    assert.equal(code, 0, stderr)
    assert.equal(loadGuardrails(project, ['tests'])[0]?.options.run, command)
  })

  test('session new adds a ready-made type that the project does not have, and starts it', async () => {
    const { project, agent, sentText } = createSessionProject(model)
    const { opencode } = parse(readFileSync(join(project, sessionFile('dev')), 'utf8'))
    writeFileSync(join(project, 'fake.yml'), stringify({ model: 'fake/fake', effort: 'high', apm: [], opencode }))
    const { code, stderr } = await agent('session', 'new', 'python-developer', '--prompt', 'prompt-ready-made', '-of', 'fake.yml', '--test-command', 'touch checked')
    assert.equal(code, 0, stderr)
    assert.match(sentText('prompt-ready-made'), /clean-code-python/)
    assert.ok(existsSync(join(project, 'checked')), 'the guardrail did not run')
  })

  test('an unknown name lists the types of the project and the ready-made types', async () => {
    const project = createFolder({ [sessionFile('mine')]: 'model: a/b\n' })
    const { code, stderr } = await runAgent(project, ['session', 'new', 'pyton', '--prompt', 'hi'])
    assert.equal(code, 1)
    assert.match(stderr, /"pyton" does not exist.*mine.*python-developer/s)
  })

  test('without a name and a terminal, session new names the available types', async () => {
    const { code, stderr } = await runAgent(createFolder({}), ['session', 'new'])
    assert.equal(code, 1)
    assert.match(stderr, /python-developer/)
  })

  test('each ready-made type is valid together with its guardrails', async () => {
    const project = createFolder({})
    const setup = new ProjectSetup(project, { ask: async () => 'true' })
    for (const { name } of new Templates().sessionTypes()) {
      await setup.addSessionType(name)
      loadGuardrails(project, loadSessionType(project, name).guardrails)
    }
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
    const text = readFileSync(join(project, '.agent_sessions/workers/nightly.yml'), 'utf8')
    for (const key of ['session_type: SESSION_TYPE', 'identity: ID_OF_AGENT', 'commit', 'poll_interval', 'idle_timeout', 'ticket_timeout', 'max_cost', 'max_turns']) {
      assert.match(text, new RegExp(`^${key}.*#`, 'm'))
    }
    assert.match(text, /to: ID_OF_HELPER/)
  })

  test('worker new stops when the file exists, and does not change it', async () => {
    const project = createFolder({ '.agent_sessions/workers/nightly.yml': 'mine' })
    for (const options of [[], ['-i']]) {
      const { code, stderr } = await runAgent(project, ['worker', 'new', 'nightly', ...options])
      assert.equal(code, 1)
      assert.match(stderr, /nightly\.yml exists/)
    }
    assert.equal(readFileSync(join(project, '.agent_sessions/workers/nightly.yml'), 'utf8'), 'mine')
  })

  test('a worker name cannot leave the workers folder', async () => {
    const project = createFolder({})
    const { code } = await runAgent(project, ['worker', 'new', '../../outside'])
    assert.equal(code, 1)
    assert.ok(!existsSync(join(project, 'outside.yml')))
  })

  test('the interactive mode needs a terminal', async () => {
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
    assert.match(readFileSync(join(project, '.agent_sessions/workers/senior.yml'), 'utf8'), /^identity: RS-2 +# the id/m)
  })

  test('the roster has the ids and the names of the board, and adds only a person that it does not have', () => {
    const roster = new Roster(createBoard('Ana', 'Bot'))
    assert.deepEqual(roster.members(), [{ id: 'RS-1', name: 'Ana' }, { id: 'RS-2', name: 'Bot' }])
    assert.deepEqual(roster.findOrAdd('Bot', 'code'), { id: 'RS-2', name: 'Bot' })
    assert.deepEqual(roster.findOrAdd('Supervisor', 'reviews'), { id: 'RS-3', name: 'Supervisor' })
    assert.equal(roster.members().length, 3)
  })
})
