import assert from 'node:assert/strict'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { after, before, describe, test } from 'node:test'
import { parse, stringify } from 'yaml'
import { ProjectSetup } from '../src/application/project-setup.ts'
import { Terminal } from '../src/entry/terminal.ts'
import { loadGuardrails } from '../src/infrastructure/guardrails/config.ts'
import { loadSessionType } from '../src/infrastructure/settings.ts'
import { Templates } from '../src/infrastructure/templates.ts'
import { TestCommandFinder } from '../src/infrastructure/test-command-finder.ts'
import { startFakeModel, type FakeModel } from './fake-model.ts'
import { createSessionProject } from './session-project.ts'
import { createFolder, runAgent, sessionFile } from './support.ts'

const TESTS_GUARDRAIL = '.agent_sessions/guardrails/tests/guardrail.yml'
const READY_MADE = [
  'bug-fixer', 'csharp-developer', 'developer', 'product-manager', 'python-developer',
  'senior-developer', 'software-architect', 'supervisor', 'typescript-developer', 'unity-developer',
]

/** A terminal that gives one answer to each question. `shown` is the text that a person sees. */
function createTerminal(answers: string[]) {
  const input = new PassThrough()
  const output = new PassThrough()
  let shown = ''
  output.on('data', (data) => {
    shown += data
    if (/: $/.test(String(data))) {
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
