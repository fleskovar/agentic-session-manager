import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { delimiter, join } from 'node:path'
import { after, before, beforeEach, describe, test } from 'node:test'
import { GuardrailPackages } from '../src/application/guardrail-packages.ts'
import { SquadRunner } from '../src/application/squad-runner.ts'
import type { Person } from '../src/domain/interviewer.ts'
import type { Route } from '../src/domain/worker.ts'
import { GuardrailCatalog } from '../src/infrastructure/guardrails/guardrail-catalog.ts'
import { NpmPackages } from '../src/infrastructure/packages/npm-packages.ts'
import { PyprojectFile } from '../src/infrastructure/packages/pyproject-file.ts'
import { PythonPackages } from '../src/infrastructure/packages/python-packages.ts'
import { loadProjectConfig, loadSessionType } from '../src/infrastructure/settings.ts'
import { SquadFile } from '../src/infrastructure/tickets/squad-file.ts'
import { startFakeModel, type FakeModel } from './fake-model.ts'
import { FakePython, fakePythonFiles, NO_PYTHON } from './fake-python.ts'
import { createSessionProject } from './session-project.ts'
import { createFolder, runAgent, sessionFile } from './support.ts'

process.env.XDG_STATE_HOME = createFolder({})

const CONFIG = { '.agent_sessions/config.yml': 'tools: { python: ./bin/python }\n' }
const guardrailFile = (name: string) => `.agent_sessions/guardrails/${name}/guardrail.yml`
const TESTS = 'use: python-tests\n'

/** A person who gives the same answer to each question. */
function createPerson(answer: boolean, isPresent = true): Person & { questions: string[] } {
  const questions: string[] = []
  return { questions, isPresent, confirm: async (question) => (questions.push(question), answer) }
}

function createProject(guardrails: Record<string, string>, packages: string[], files: Record<string, string> = {}) {
  const rules = Object.fromEntries(Object.entries(guardrails).map(([name, text]) => [guardrailFile(name), text]))
  const project = createFolder({ [sessionFile('dev')]: 'model: a/b\n', ...CONFIG, ...fakePythonFiles(packages), ...rules, ...files })
  const all = (person: Person) => new GuardrailPackages(new GuardrailCatalog(project).loadAll(), loadProjectConfig(project), project, person)
  const read = (path = 'pyproject.toml') => readFileSync(join(project, path), 'utf8')
  return { project, python: new FakePython(project), all, read }
}

describe('the packages that a guardrail needs', () => {
  const dependencies = (text: string) => {
    const project = createFolder({ [guardrailFile('tests')]: text })
    return new GuardrailCatalog(project).load(['tests'])[0]?.dependencies
  }

  test('python-tests needs pytest and pytest-testmon, and csharp-tests needs no package', () => {
    assert.deepEqual(dependencies(TESTS), { python: ['pytest', 'pytest-testmon'], npm: [] })
    assert.deepEqual(dependencies('use: csharp-tests\n'), { python: [], npm: [] })
  })

  test('an entry in guardrail.yml replaces the built-in entry for the same package', () => {
    assert.deepEqual(dependencies(`${TESTS}dependencies: { python: ["PyTest>=8", pytest-cov, "pytest_testmon==2.1"] }\n`)?.python, ['PyTest>=8', 'pytest-cov', 'pytest_testmon==2.1'])
    assert.deepEqual(dependencies(`${TESTS}dependencies: { python: [pytest-cov], npm: [eslint] }\n`), { python: ['pytest-cov', 'pytest', 'pytest-testmon'], npm: ['eslint'] })
  })
})

describe('the versions of the packages', () => {
  test('a Python package is missing when it is absent or when its version is wrong', { skip: NO_PYTHON }, () => {
    const { project } = createProject({}, ['pytest==7.4', 'pytest_cov==5.0', 'ruff==1.0rc1'])
    const missing = (...wanted: string[]) => new PythonPackages(project, './bin/python').missing(wanted)
    assert.deepEqual(missing('pytest>=8', 'pytest>=7,<8', 'pytest', 'PyTest-Cov[toml]>=5', 'mypy'), [{ requirement: 'pytest>=8', installed: '7.4' }, { requirement: 'mypy' }])
    // A person installed this version, so it counts, although it is not a final release.
    assert.deepEqual(missing('ruff>=0.9'), [])
    // pip does not install a package that is for a different system.
    assert.deepEqual(missing('pywin32; sys_platform == "nothing"'), [])
  })

  test('an npm package is missing when it is absent or when its version is wrong', () => {
    const tool = (version: string) => JSON.stringify({ name: 'eslint', version })
    const project = createFolder({ 'package.json': '{"devDependencies":{"eslint":"*","listed-only":"*"}}', 'node_modules/eslint/package.json': tool('8.57.0') })
    const missing = (...wanted: string[]) => new NpmPackages(project).missing(wanted)
    assert.deepEqual(missing('eslint', 'eslint@^8', 'eslint@^9', '@scope/tool@1', 'listed-only'), [
      { requirement: 'eslint@^9', installed: '8.57.0' }, { requirement: '@scope/tool@1' }, { requirement: 'listed-only' },
    ])
  })

  test('the question shows the installed version', { skip: NO_PYTHON }, async () => {
    const { all } = createProject({ tests: `${TESTS}dependencies: { python: ["pytest>=8"] }\n` }, ['pytest==7.4', 'pytest-testmon'])
    const person = createPerson(false)
    await all(person).install()
    assert.match(person.questions.join(), /pytest>=8 \(installed: 7\.4\)/)
  })
})

describe('the group in pyproject.toml', { skip: NO_PYTHON }, () => {
  /** Writes the group and returns the new text. */
  const write = (text: string, packages: string[]) => {
    const project = createFolder({ 'pyproject.toml': text })
    new PyprojectFile(project, 'python3').writeGroup(packages)
    return readFileSync(join(project, 'pyproject.toml'), 'utf8')
  }

  const PROJECT = '# The shop\n[project]\nname = "shop"   # short\nversion = "1"\ndependencies = ["flask>=3"]\n'

  test('a file without the group gets it, and each other line stays', () => {
    assert.equal(write(PROJECT, ['a', 'b>=2']), `${PROJECT}\n[dependency-groups]\nguardrails = ["a", "b>=2"]\n`)
    const groups = '[dependency-groups]  # tools\ndev = [\n  "ruff",  # lint\n]\n\n[tool.ruff]\nguardrails = ["other"]\n'
    assert.equal(write(PROJECT + groups, ['a']), PROJECT + groups.replace('# tools\n', '# tools\nguardrails = ["a"]\n'))
    assert.equal(write('[dependency-groups]\r\ndev = []\r\n', ['a']), '[dependency-groups]\r\nguardrails = ["a"]\r\ndev = []\r\n')
  })

  test('the group of the file is replaced, also with more than one line', () => {
    const file = (group: string) => `[dependency-groups]\ndev = ["ruff"]\n${group} # the tool\n[tool.x]\ny = 1979-05-27\n`
    assert.equal(write(file('guardrails = [\n  "a[x]",  # ]\n  \'b\',\n]'), ['c']), file('guardrails = ["c"]'))
    assert.equal(write(file('guardrails = ["a"]'), []), file('guardrails = []'))
  })

  test('a file that the tool cannot change safely stays as it was, and the message gives the lines', () => {
    for (const text of ['dependency-groups = { dev = ["ruff"] }\n', '"dependency-groups".dev = ["ruff"]\n', 'text = """\n[dependency-groups]\n"""\n[dependency-groups]\nguardrails = ["a"]\n']) {
      const project = createFolder({ 'pyproject.toml': text })
      assert.throws(() => new PyprojectFile(project, 'python3').writeGroup(['b>=2']), /pyproject\.toml[^]*\[dependency-groups\]\nguardrails = \["b>=2"\]/, text)
      assert.equal(readFileSync(join(project, 'pyproject.toml'), 'utf8'), text)
    }
  })

  test('a file with a mistake stops the installation before pip runs', async () => {
    const { all, python } = createProject({ tests: TESTS }, [], { 'pyproject.toml': '[project\n' })
    await assert.rejects(all(createPerson(true)).install(), /pyproject\.toml/)
    assert.deepEqual(python.packages(), [])
  })

  test('install writes only what it installed, and creates the file when the project has none', async () => {
    const { all, python, read } = createProject({ tests: `${TESTS}dependencies: { python: ["pytest-testmon>=2"] }\n` }, ['pytest'])
    await all(createPerson(true)).install()
    assert.deepEqual(python.packages(), ['pytest', 'pytest-testmon'])
    assert.equal(read(), '[dependency-groups]\nguardrails = ["pytest-testmon>=2"]\n')
  })

  test('install does not add a package to the group when the project lists it', async () => {
    const own = '[project]\nname = "x"\nversion = "1"\noptional-dependencies = { test = ["PyTest>=7"] }\n'
    const { all, python, read } = createProject({ tests: TESTS }, [], { 'pyproject.toml': own })
    await all(createPerson(true)).install()
    assert.deepEqual(python.packages(), ['pytest', 'pytest-testmon'])
    assert.equal(read(), `${own}\n[dependency-groups]\nguardrails = ["pytest-testmon"]\n`)
  })

  test('a colleague with the same file installs the packages, and the file does not change', async () => {
    const text = '[dependency-groups]\nguardrails = [ "pytest", "pytest-testmon" ]\n'
    const { all, python, read } = createProject({ tests: TESTS }, [], { 'pyproject.toml': text })
    await all(createPerson(true)).install()
    assert.deepEqual(python.packages(), ['pytest', 'pytest-testmon'])
    assert.equal(read(), text)
  })

  test('a new version in the guardrail replaces the old entry of the group', async () => {
    const text = '[dependency-groups]\nguardrails = ["PyTest>=7", "pytest-testmon"]\n'
    const { all, read } = createProject({ tests: `${TESTS}dependencies: { python: ["pytest>=8"] }\n` }, ['pytest==7.4', 'pytest-testmon'], { 'pyproject.toml': text })
    await all(createPerson(true)).install()
    assert.equal(read(), '[dependency-groups]\nguardrails = ["pytest-testmon", "pytest>=8"]\n')
  })

  test('prune deletes a package from the file and from the environment, but not a package that the project lists', async () => {
    const text = '[dependency-groups]\ndev = ["ruff"]\nguardrails = ["mypy>=1", "ruff", "pytest"]\n'
    const { all, python, read } = createProject({ tests: TESTS }, ['mypy', 'ruff', 'pytest', 'flask'], { 'pyproject.toml': text })
    const person = createPerson(true)
    await all(person).prune()
    assert.deepEqual(python.packages(), ['ruff', 'pytest', 'flask'])
    assert.equal(read(), text.replace('"mypy>=1", "ruff", ', ''))
    assert.match(person.questions.join(), /mypy.*ruff/)
  })

  test('without agreement, install and prune change nothing', async () => {
    const text = '[dependency-groups]\nguardrails = ["mypy"]\n'
    const { all, python, read } = createProject({ tests: TESTS }, ['mypy'], { 'pyproject.toml': text })
    await all(createPerson(false)).install()
    await all(createPerson(false)).prune()
    assert.deepEqual([python.packages(), read()], [['mypy'], text])
  })

  test('an environment without pip gets a message, and a package that is there still counts', () => {
    const project = createFolder({ 'env/lib/ruff-1.0.dist-info/METADATA': 'Metadata-Version: 2.1\nName: ruff\nVersion: 1.0\n' })
    execFileSync('python3', ['-m', 'venv', '--without-pip', '.venv'], { cwd: project })
    const packages = new PythonPackages(project, 'PYTHONPATH=env/lib .venv/bin/python')
    assert.deepEqual(packages.missing(['ruff', 'mypy']), [{ requirement: 'mypy' }])
    assert.throws(() => packages.install(['mypy']), /has no pip/)
    assert.ok(!existsSync(join(project, 'pyproject.toml')))
  })

  test('a real environment: install, use the group with pip, and prune', async () => {
    const wheels = createFolder({})
    // A wheel is a zip file, so no build tool and no network are necessary.
    execFileSync('python3', ['-c', `
import zipfile
for name, version in (("pytest", "7.0"), ("pytest", "8.1"), ("pytest_testmon", "2.1")):
    info = f"{name}-{version}.dist-info"
    with zipfile.ZipFile(f"{name}-{version}-py3-none-any.whl", "w") as wheel:
        wheel.writestr(f"{info}/METADATA", f"Metadata-Version: 2.1\\nName: {name.replace("_", "-")}\\nVersion: {version}\\n")
        wheel.writestr(f"{info}/WHEEL", "Wheel-Version: 1.0\\nGenerator: test\\nRoot-Is-Purelib: true\\nTag: py3-none-any\\n")
        wheel.writestr(f"{info}/RECORD", "")
`], { cwd: wheels })
    const project = createFolder({
      [sessionFile('dev')]: 'model: a/b\n',
      '.agent_sessions/config.yml': 'tools: { python: .venv/bin/python }\n',
      [guardrailFile('tests')]: `${TESTS}dependencies: { python: ["pytest>=8"] }\n`,
    })
    const env = { ...process.env, PIP_NO_INDEX: '1', PIP_FIND_LINKS: wheels, PIP_DISABLE_PIP_VERSION_CHECK: '1' }
    execFileSync('python3', ['-m', 'venv', '.venv'], { cwd: project })
    const pip = (...args: string[]) => execFileSync(join(project, '.venv/bin/python'), ['-m', 'pip', ...args], { cwd: project, env, encoding: 'utf8', stdio: 'pipe' })
    const installed = () => pip('freeze', '--all').split('\n').filter((line) => line.startsWith('pytest'))
    const agent = async (...args: string[]) => {
      const { code, stderr } = await runAgent(project, args, env as Record<string, string>)
      assert.equal(code, 0, stderr)
    }
    pip('install', 'pytest==7.0')

    await agent('guardrails', 'install', '--yes')
    assert.deepEqual(installed(), ['pytest==8.1', 'pytest-testmon==2.1'])
    pip('uninstall', '--yes', 'pytest', 'pytest-testmon')
    pip('install', '--group', 'guardrails')
    assert.deepEqual(installed(), ['pytest==8.1', 'pytest-testmon==2.1'])

    rmSync(join(project, '.agent_sessions/guardrails/tests'), { recursive: true })
    await agent('guardrails', 'prune', '--yes')
    assert.deepEqual(installed(), [])
    assert.equal(readFileSync(join(project, 'pyproject.toml'), 'utf8'), '[dependency-groups]\nguardrails = []\n')
  })
})

describe('npm packages', () => {
  const realPath = process.env.PATH
  let project: string
  /** npm that writes its arguments to a file. "npm ls" is the real command. */
  beforeEach(() => {
    const npm = execFileSync('which', ['npm'], { encoding: 'utf8', env: { ...process.env, PATH: realPath } }).trim()
    project = createFolder({ 'package.json': '{"dependencies":{"own":"^1"}}', 'bin/npm': `#!/bin/sh\n[ "$1" = ls ] && exec "${npm}" "$@"\necho "$@" >> npm.txt\n` })
    chmodSync(join(project, 'bin/npm'), 0o755)
    process.env.PATH = `${join(project, 'bin')}${delimiter}${realPath}`
  })
  after(() => { process.env.PATH = realPath })

  test('the tool remembers only the packages that package.json did not have', () => {
    const npm = new NpmPackages(project)
    npm.install(['own@^1', '@scope/tool@^2'])
    assert.equal(readFileSync(join(project, 'npm.txt'), 'utf8'), 'install -- own@^1\ninstall --save-dev -- @scope/tool@^2\n')
    assert.deepEqual(npm.unused(['@scope/tool@^3']), [])
    assert.deepEqual(npm.unused([]), ['@scope/tool'])
    npm.uninstall(['@scope/tool'])
    assert.match(readFileSync(join(project, 'npm.txt'), 'utf8'), /uninstall -- @scope\/tool\n$/)
    assert.deepEqual(npm.unused([]), [])
  })

  test('a project without package.json stops with a message', () => {
    assert.throws(() => new NpmPackages(createFolder({})).missing(['eslint']), /package\.json does not exist/)
  })
})

describe('the start of a session', { skip: NO_PYTHON }, () => {
  const lint = (name: string) => `use: command\noptions: { run: "true" }\ndependencies: { python: [${name}] }\n`

  test('with an agreement, prepare installs the packages, and a refusal stops the start', async () => {
    const { all, python } = createProject({ tests: TESTS }, ['pytest'])
    const [no, yes] = [createPerson(false), createPerson(true)]
    await assert.rejects(all(no).prepare(), /pytest-testmon/)
    assert.deepEqual(python.packages(), ['pytest'])
    await all(yes).prepare()
    assert.deepEqual(python.packages(), ['pytest', 'pytest-testmon'])
    await all(yes).prepare()
    assert.deepEqual([no.questions.length, yes.questions.length], [1, 1])
  })

  test('without a person, prepare asks nothing and names the command', async () => {
    const { all, python } = createProject({ tests: TESTS }, ['pytest'])
    const nobody = createPerson(true, false)
    await assert.rejects(all(nobody).prepare(), /pytest-testmon[^]*agent guardrails install/)
    assert.deepEqual([python.packages(), nobody.questions], [['pytest'], []])
  })

  test('without a guardrail that has packages, no program runs', async () => {
    const { all, python } = createProject({ lint: 'use: command\noptions: { run: "true" }\n' }, [])
    await all(createPerson(true)).prepare()
    assert.deepEqual(python.calls(), [])
  })

  test('a missing "tools.python" stops before the question, but only when a package is missing', async () => {
    const { project, all } = createProject({ lint: lint('ruff') }, [], { '.agent_sessions/config.yml': '{}\n' })
    const path = process.env.PATH
    const person = createPerson(true)
    process.env.PATH = `${join(project, 'bin')}${delimiter}${path}`
    try {
      await assert.rejects(all(person).prepare(), /tools\.python/)
      writeFileSync(join(project, 'bin/packages.json'), '["ruff"]')
      await all(person).prepare()
    } finally {
      process.env.PATH = path
    }
    assert.deepEqual(person.questions, [])
  })

  test('a worker needs the guardrails of its session type, its own changes and its routes', () => {
    const { project } = createProject({ a: lint('a'), b: lint('b'), c: lint('c'), d: lint('d') }, [], { [sessionFile('dev')]: 'model: a/b\nguardrails: [a, b]\n' })
    const guardrails = { enable: ['c'], disable: ['b'] }
    const settings = { session_type: 'dev', provider: { command: [], options: {} }, poll_interval: 1, idle_timeout: 1, ticket_timeout: 1, commit: true, guardrails }
    const names = (route: Route[]) =>
      GuardrailPackages.guardrailsOf(project, loadSessionType(project, 'dev'), { ...settings, route }).map(({ name }) => name)
    assert.deepEqual(names([]), ['a', 'c'])
    assert.deepEqual(names([{ when: { type: 'bug' }, set: { guardrails: ['b', 'd'] } }, { when: { type: 'x' }, set: { model: 'a/c' } }]), ['a', 'c', 'd'])
  })

  test('a squad asks one time for all agents, before the first worktree', async () => {
    const LPM = join(import.meta.dirname, '../node_modules/.bin/lpm')
    const squad = 'agents: { ada: { session_type: dev }, bob: { session_type: dev }, eve: { session_type: dev, guardrails: { enable: [other] } } }\n'
    const { project, python } = createProject({ lint: lint('ruff'), other: lint('mypy'), unused: lint('black') }, [], {
      [sessionFile('dev')]: 'model: local/x\nopencode: { providers: { local: { name: Local } } }\nguardrails: [lint]\n',
      '.agent_sessions/squads/shop.squad.yml': squad,
    })
    execFileSync(LPM, ['init', '--template', 'scrum', '--prefix', 'T', '--local', '--no-git'], { cwd: project, env: { ...process.env, LPM_HOME: createFolder({}) }, stdio: 'pipe' })
    const person = createPerson(false)
    await assert.rejects(new SquadRunner(new SquadFile(project, 'shop', project)).start(['ada', 'bob', 'eve'], person), /guardrails install/)
    assert.equal(person.questions.length, 1)
    assert.match(person.questions.join(), /ruff, mypy/)
    assert.doesNotMatch(person.questions.join(), /black/)
    assert.ok(!existsSync(`${project}-worktrees`))
    assert.deepEqual(python.packages(), [])
  })

  describe('with the command', () => {
    let model: FakeModel
    before(async () => { model = await startFakeModel() })
    after(() => model.close())

    const create = (settings: string, files: Record<string, string> = {}) => {
      const base = createSessionProject(model, { settings, files: { ...CONFIG, ...fakePythonFiles([]), [guardrailFile('lint')]: lint('ruff'), '.gitignore': 'bin/\n', ...files } })
      return { ...base, python: new FakePython(base.project) }
    }

    test('without a terminal, a session stops before the agent starts, and a different session type starts', async () => {
      const { agent, python, project } = create('guardrails: [lint]\nsetup: ["touch setup.txt"]\n')
      const stopped = await agent('session', 'new', 'dev', '--prompt', 'prompt-one')
      assert.equal(stopped.code, 1)
      assert.match(stopped.stderr, /ruff[^]*agent guardrails install/)
      assert.ok(!existsSync(join(project, 'setup.txt')))
      const calls = python.calls().length
      const started = await agent('session', 'new', 'dev', '--prompt', 'prompt-two', '--guardrails-disable', 'lint')
      assert.equal(started.code, 0, started.stderr)
      assert.equal(python.calls().length, calls)
    })

    test('a worker stops before it takes a ticket', async () => {
      const provider = 'touch ticket-taken.txt'
      const { agent, project } = create('guardrails: [lint]\n', { '.agent_sessions/workers/night.yml': `session_type: dev\nidentity: RS-1\nprovider: { command: [sh, -c, "${provider}"] }\nidle_timeout: 1s\npoll_interval: 1s\n` })
      const { code, stderr } = await agent('run', 'night')
      assert.equal(code, 1)
      assert.match(stderr, /ruff[^]*agent guardrails install/)
      assert.ok(!existsSync(join(project, 'ticket-taken.txt')))
    })
  })
})

describe('the packages of the entries in a session type', { skip: NO_PYTHON }, () => {
  test('prune keeps a package that only a flavor of a session type needs', async () => {
    const entry = (name: string) => `{ guardrails: [{ use: python-tests, name: ${name} }] }`
    const { project, all, python } = createProject({}, [], { [sessionFile('dev')]: `model: a/b\nflavors: { web: ${entry('web')} }\n` })
    await all(createPerson(true)).install()
    assert.deepEqual(python.packages(), ['pytest', 'pytest-testmon'])
    await all(createPerson(true)).prune()
    assert.deepEqual(python.packages(), ['pytest', 'pytest-testmon'])
    writeFileSync(join(project, sessionFile('dev')), 'model: a/b\n')
    await all(createPerson(true)).prune()
    assert.deepEqual(python.packages(), [])
  })

  test('two routes can use one name with different options', () => {
    const { project } = createProject({}, [])
    const guardrails = { enable: [], disable: [] }
    const settings = { session_type: 'dev', provider: { command: [], options: {} }, poll_interval: 1, idle_timeout: 1, ticket_timeout: 1, commit: true, guardrails }
    const route = ['a', 'b'].map((run) => ({ when: { type: run }, set: { guardrails: [{ use: 'command', name: 'check', options: { run } }] } }))
    assert.deepEqual(GuardrailPackages.guardrailsOf(project, loadSessionType(project, 'dev'), { ...settings, route }).map(({ options }) => options), [{ run: 'a' }, { run: 'b' }])
  })
})
