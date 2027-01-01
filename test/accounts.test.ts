import assert from 'node:assert/strict'
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, describe, test } from 'node:test'
import { ModelAccess } from '../src/application/model-access.ts'
import { SquadRunner } from '../src/application/squad-runner.ts'
import type { Person } from '../src/domain/interviewer.ts'
import { SessionModels } from '../src/domain/session-models.ts'
import { loadSessionType } from '../src/infrastructure/settings.ts'
import { Roster } from '../src/infrastructure/tickets/roster.ts'
import { SquadFile } from '../src/infrastructure/tickets/squad-file.ts'
import { initBoard, NO_LPM } from './lpm-board.ts'
import { createFolder, runAgent, sessionFile } from './support.ts'

const PATH = process.env.PATH
const LOCAL_PROVIDER = 'opencode: { providers: { local: { name: Local } }, agents: { explore: { model: local/small#high } } }'
/** Stops a session after the check of the accounts and before OpenCode starts, so no test calls a provider. */
const STOP = 'setup: ["echo key=[$ANTHROPIC_API_KEY]; exit 7"]'

/** Claude Code with a login that is a file. "refuse" is a person who cancels the login. OpenCode asks it for the models. */
const CLAUDE = `#!/usr/bin/env node
const { appendFileSync, existsSync, writeFileSync } = require('node:fs')
const [home, command] = [process.env.HOME, process.argv.slice(2, 4).join(' ')]
if (command.startsWith('auth')) appendFileSync(home + '/claude.log', command + ' key=[' + (process.env.ANTHROPIC_API_KEY ?? '') + ']\\n')
if (command === 'auth login' && !existsSync(home + '/refuse')) writeFileSync(home + '/claude-login', '')
if (command.startsWith('auth')) process.exit(existsSync(home + '/claude-login') ? 0 : 1)
require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const { type, request_id } = JSON.parse(line)
  const response = { commands: [], agents: [], account: {}, models: [{ value: 'opus', displayName: 'Opus', description: 'Opus' }] }
  if (type === 'control_request') console.log(JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id, response } }))
})
`

/** An empty home folder with a stand-in for Claude Code. OpenCode is the real program, and it has no account. */
function createHome(files: Record<string, string> = {}) {
  const home = createFolder({ 'bin/claude': CLAUDE, ...files })
  chmodSync(join(home, 'bin/claude'), 0o755)
  const blocked = 'http://127.0.0.1:9'
  const env = {
    HOME: home, XDG_DATA_HOME: '', XDG_CONFIG_HOME: '', XDG_STATE_HOME: '', XDG_CACHE_HOME: '', ANTHROPIC_API_KEY: '',
    HTTP_PROXY: blocked, HTTPS_PROXY: blocked, NO_PROXY: '127.0.0.1,localhost', OPENCODE_DISABLE_MODELS_FETCH: '1',
    PATH: `${join(home, 'bin')}:${PATH}`,
  }
  return { home, env, claudeCalls: () => existsSync(join(home, 'claude.log')) ? readFileSync(join(home, 'claude.log'), 'utf8').trim().split('\n') : [] }
}

function createProject(settings: string, files: Record<string, string> = {}): string {
  return createFolder({ [sessionFile('dev')]: `${settings}\n`, 'apm.yml': '', ...files })
}

/** A person who gives the same answer to each question, or who decides for each question. */
function createPerson(answer: boolean | ((question: string) => boolean)): Person & { questions: string[] } {
  const questions: string[] = []
  const decide = typeof answer === 'boolean' ? () => answer : answer
  return { questions, isPresent: true, confirm: async (question) => (questions.push(question), decide(question)) }
}

describe('the models of a session type', () => {
  test('the main agent and the sub-agents need accounts, but not for a provider that the file defines', () => {
    const models = (settings: string) => new SessionModels(loadSessionType(createProject(settings), 'dev'))
    assert.deepEqual(models('model: anthropic/one\neffort: high\nopencode: { agents: { explore: { model: opencode/two#max } } }').needAccount(), ['opencode/two', 'anthropic/one'])
    assert.deepEqual(models(`model: anthropic/one\n${LOCAL_PROVIDER}`).needAccount(), ['anthropic/one'])
    assert.deepEqual(models(`model: local/big\n${LOCAL_PROVIDER}`).needAccount(), [])
  })

  // C6
  test('the model of the synopsis needs an account, and the session can use its provider', () => {
    const project = createProject('model: anthropic/one', { '.asm/config.yml': 'synopsis_model: opencode/small#low\n' })
    const models = new SessionModels(loadSessionType(project, 'dev'))
    assert.deepEqual(models.needAccount(), ['anthropic/one', 'opencode/small'])
    assert.deepEqual(models.providers(), ['anthropic', 'opencode'])
  })
})

// M14: /mode auto can use the model at any time.
test('the approval model needs an account, and the session can use its provider', () => {
  const project = createProject('model: anthropic/one', { '.asm/config.yml': 'approval_model: opencode/small#low\n' })
  const models = new SessionModels(loadSessionType(project, 'dev'))
  assert.deepEqual(models.needAccount(), ['anthropic/one', 'opencode/small'])
  assert.deepEqual(models.providers(), ['anthropic', 'opencode'])
})

describe('accounts without a terminal', { concurrency: 4 }, () => {
  test('a missing account stops the session before the packages, and the message gives the command', async () => {
    const { env, home } = createHome()
    const project = createProject(`model: anthropic/claude-fable-5-2\napm_commands: ["touch ${home}/installed"]\n${STOP}`)
    const { code, stderr } = await runAgent(project, ['session', 'new', 'dev', '--prompt', 'x'], env)
    assert.equal(code, 1)
    assert.match(stderr, /anthropic\/claude-fable-5-2 .*"anthropic".*asm login anthropic/s)
    assert.ok(!existsSync(join(home, 'installed')))
    assert.doesNotMatch(stderr, /exit code 7/)
  })

  test('an API key in the environment is an account', async () => {
    const { env } = createHome()
    const project = createProject(`model: anthropic/claude-fable-5-2\n${STOP}`)
    const { stderr } = await runAgent(project, ['session', 'new', 'dev', '--prompt', 'x'], { ...env, ANTHROPIC_API_KEY: 'fake' })
    assert.match(stderr, /key=\[fake\][^]*exit code 7/)
    assert.doesNotMatch(stderr, /asm login|does not offer/)
  })

  test('a model that the account does not offer gives a warning, and the session starts', async () => {
    const { env } = createHome()
    const project = createProject(`model: anthropic/no-such-model\n${STOP}`)
    const { stderr } = await runAgent(project, ['session', 'new', 'dev', '--prompt', 'x'], { ...env, ANTHROPIC_API_KEY: 'fake' })
    assert.match(stderr, /anthropic\/no-such-model[^]*exit code 7/)
  })

  test('a free model of OpenCode needs no account', async () => {
    const project = createProject(`model: opencode/big-pickle\n${STOP}`)
    const { stderr } = await runAgent(project, ['session', 'new', 'dev', '--prompt', 'x'], createHome().env)
    assert.match(stderr, /exit code 7/)
    assert.doesNotMatch(stderr, /asm login|does not offer/)
  })

  test('a paid model of OpenCode needs an account', async () => {
    const project = createProject(`model: opencode/deepseek-v4.1-flash\n${STOP}`)
    const { stderr } = await runAgent(project, ['session', 'new', 'dev', '--prompt', 'x'], createHome().env)
    assert.match(stderr, /opencode\/deepseek-v4\.1-flash .*asm login opencode/)
    assert.doesNotMatch(stderr, /exit code 7/)
  })

  test('the user can turn the free models off with the variable of OpenCode', async () => {
    const project = createProject(`model: opencode/big-pickle\n${STOP}`)
    const { stderr } = await runAgent(project, ['session', 'new', 'dev', '--prompt', 'x'], { ...createHome().env, OPENCODE_DISABLE_FREE_MODELS: '1' })
    assert.match(stderr, /asm login opencode/)
  })

  test('asm login needs a terminal', async () => {
    const { code, stderr } = await runAgent(createFolder({}), ['login', 'anthropic'], createHome().env)
    assert.equal(code, 1)
    assert.match(stderr, /terminal/)
    assert.doesNotMatch(stderr, /Usage/)
  })

  test('a worker stops before it asks for a ticket, also when only a route needs the account', async () => {
    const { env, home } = createHome()
    const worker = `provider: { command: [touch, ${home}/asked] }\nidentity: RS-1\nsession_type: dev\nroute: [{ when: { hard: true }, set: { model: anthropic/claude-fable-5-2 } }]\n`
    const project = createProject(`model: local/big\n${LOCAL_PROVIDER}`, { '.asm/workers/w.yml': worker })
    const { code, stderr } = await runAgent(project, ['run', 'w'], env)
    assert.equal(code, 1)
    assert.match(stderr, /asm login anthropic/)
    assert.ok(!existsSync(join(home, 'asked')))
  })
})

// These tests change the environment of this process, so they run one after the other.
describe('accounts with a person at the terminal', () => {
  let home: ReturnType<typeof createHome>
  beforeEach(() => {
    home = createHome()
    Object.assign(process.env, home.env)
  })

  const access = (settings: string, person: Person) => new ModelAccess([loadSessionType(createProject(settings), 'dev')], person)
  const logins = () => home.claudeCalls().filter((call) => call.startsWith('auth login'))

  test('the Claude subscription needs the login of Claude Code and of OpenCode, and only one time', async () => {
    process.env.ANTHROPIC_API_KEY = 'fake'
    const settings = 'model: claude-agent/opus'
    await access(settings, createPerson(true)).prepare()
    assert.deepEqual(logins(), ['auth login key=[]'])
    // Without a person, this check stops when one of the two logins is absent.
    await access(settings, { ...createPerson(true), isPresent: false }).prepare()
    assert.equal(logins().length, 1)
    assert.ok(home.claudeCalls().every((call) => call.endsWith('key=[]')), 'Claude Code sees the API key')
  })

  test('OpenCode is connected, but Claude Code has no login: the account is missing', async () => {
    const settings = 'model: claude-agent/opus'
    await access(settings, createPerson(true)).prepare()
    rmSync(join(home.home, 'claude-login'))
    await assert.rejects(access(settings, { ...createPerson(true), isPresent: false }).prepare(), /asm login claude-agent/)
  })

  test('a cancelled login starts again when the person agrees, and the session continues', async (context) => {
    const print = context.mock.method(console, 'error', () => {})
    const refusal = join(home.home, 'refuse')
    writeFileSync(refusal, '')
    const person = createPerson(() => (rmSync(refusal), true))
    await access('model: claude-agent/opus', person).prepare()
    assert.equal(logins().length, 2)
    assert.equal(person.questions.length, 1)
    assert.match(person.questions[0]!, /"claude-agent" did not succeed[^]*Try again\?/)
    assert.match(String(print.mock.calls[0]?.arguments[0]), /claude-agent\/opus[^]*Claude subscription/)
  })

  test('a person who does not repeat a cancelled login stops the command, and the same command continues later', async () => {
    writeFileSync(join(home.home, 'refuse'), '')
    await assert.rejects(access('model: claude-agent/opus', createPerson(false)).prepare(), /"claude-agent" is not connected[^]*same command/)
    assert.equal(logins().length, 1)
  })

  test('without Claude Code, the question says where to get it, and the login continues after the installation', async () => {
    const programs = join(home.home, 'programs')
    mkdirSync(programs)
    symlinkSync(process.execPath, join(programs, 'node'))
    process.env.PATH = `${programs}:/usr/bin:/bin`
    const person = createPerson(() => (copyFileSync(join(home.home, 'bin/claude'), join(programs, 'claude')), true))
    await access('model: claude-agent/opus', person).prepare()
    assert.equal(person.questions.length, 1)
    assert.match(person.questions[0]!, /https:\/\/claude\.com\/claude-code/)
  })

  test('only a session with the Claude subscription hides the API key from its programs', () => {
    process.env.ANTHROPIC_API_KEY = 'fake'
    access('model: anthropic/claude-fable-5-2', createPerson(true)).share()
    assert.equal(process.env.ANTHROPIC_API_KEY, 'fake')
    access('model: anthropic/claude-fable-5-2\nopencode: { agents: { general: { model: claude-agent/opus } } }', createPerson(true)).share()
    assert.equal(process.env.ANTHROPIC_API_KEY, undefined)
  })

  test('the person decides if a session starts with a model that the account does not offer', async () => {
    process.env.ANTHROPIC_API_KEY = 'fake'
    const [yes, no] = [createPerson(true), createPerson(false)]
    await access('model: anthropic/no-such-model', yes).prepare()
    assert.equal(yes.questions.length, 1)
    assert.match(yes.questions[0]!, /anthropic\/no-such-model[^]*different model[^]*Start anyway\?/)
    await assert.rejects(access('model: anthropic/no-such-model', no).prepare(), /anthropic\/no-such-model[^]*same command/)
  })

  test('for a model that the account does not offer, the person can log in with a different account', async () => {
    let starts = 0
    const person = createPerson((question) => !question.endsWith('Start anyway?') || ++starts === 2)
    await access('model: claude-agent/no-such-model', person).prepare()
    assert.deepEqual(person.questions.map((question) => question.split('\n').at(-1)), ['Start anyway?', 'Log in to "claude-agent" with a different account now?', 'Start anyway?'])
    assert.equal(logins().length, 2)
  })

  test('a squad asks each question one time, and it changes nothing before all accounts are ready', { skip: NO_LPM }, async () => {
    process.env.ANTHROPIC_API_KEY = 'fake'
    writeFileSync(join(home.home, 'refuse'), '')
    const project = createProject('model: anthropic/no-such-model', {
      [sessionFile('senior')]: 'model: claude-agent/opus\n',
      '.asm/squads/shop.squad.yml': 'agents: { ada: { session_type: dev }, bob: { session_type: dev }, sue: { session_type: senior } }\n',
    })
    initBoard(project)
    let attempts = 0
    const person = createPerson((question) => !question.endsWith('Try again?') || ++attempts < 3)
    const squad = new SquadFile(project, 'shop', project)
    await assert.rejects(new SquadRunner(squad).start(['ada', 'bob', 'sue'], person), /"claude-agent" is not connected/)
    assert.deepEqual(new Roster(project).members(), [])
    assert.equal(person.questions.filter((question) => question.endsWith('Start anyway?')).length, 1)
    assert.equal(attempts, 3, 'an earlier answer does not repeat a login')
  })
})
