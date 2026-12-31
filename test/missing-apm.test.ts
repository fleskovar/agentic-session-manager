import assert from 'node:assert/strict'
import { mkdirSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, test } from 'node:test'
import { AgentPackage } from '../src/application/agent-package.ts'
import { SquadRunner } from '../src/application/squad-runner.ts'
import type { Person } from '../src/domain/interviewer.ts'
import { loadSessionType } from '../src/infrastructure/settings.ts'
import { SquadFile } from '../src/infrastructure/tickets/squad-file.ts'
import { createFolder, runAgent, sessionFile } from './support.ts'

const PATH = process.env.PATH
const APM_ADDRESS = 'https://github.com/microsoft/apm'
const PLAIN = 'model: anthropic/claude-fable-5-2\n'
const WITH_PACKAGES = `${PLAIN}apm_commands: ["true"]\n`

/** A PATH with node and without apm. "install" adds a stand-in for apm to it. */
function createPrograms() {
  const folder = join(createFolder({}), 'programs')
  mkdirSync(folder)
  symlinkSync(process.execPath, join(folder, 'node'))
  return { path: `${folder}:/usr/bin:/bin`, install: () => symlinkSync('/usr/bin/true', join(folder, 'apm')) }
}

/** An empty home folder, so that each account is missing. */
function withoutAccounts(path: string): Record<string, string> {
  return { HOME: createFolder({}), XDG_DATA_HOME: '', XDG_CONFIG_HOME: '', XDG_STATE_HOME: '', XDG_CACHE_HOME: '', ANTHROPIC_API_KEY: '', PATH: path }
}

function createPerson(decide: () => boolean): Person & { questions: string[] } {
  const questions: string[] = []
  return { questions, isPresent: true, confirm: async (question) => (questions.push(question), decide()) }
}

// The user must not do a login for a command that cannot start.
describe('a missing apm', () => {
  let programs: ReturnType<typeof createPrograms>
  beforeEach(() => {
    programs = createPrograms()
    process.env.PATH = programs.path
  })
  afterEach(() => {
    process.env.PATH = PATH
  })

  const sessionType = (settings: string) => loadSessionType(createFolder({ [sessionFile('dev')]: settings }), 'dev')

  test('the command waits for the installation and then continues', async () => {
    const answers = [() => true, () => (programs.install(), true)]
    const person = createPerson(() => answers.shift()!())
    await AgentPackage.prepare([sessionType(WITH_PACKAGES)], person)
    assert.equal(person.questions.length, 2)
    assert.match(person.questions[0]!, new RegExp(`"dev" needs the program apm[^]*${APM_ADDRESS}[^]*Try again\\?$`))
  })

  test('a person who says no stops the command', async () => {
    await assert.rejects(AgentPackage.prepare([sessionType(WITH_PACKAGES)], createPerson(() => false)), /Nothing started[^]*same command/)
  })

  test('a session type without packages does not need apm', async () => {
    const person = createPerson(() => false)
    await AgentPackage.prepare([sessionType(PLAIN)], person)
    assert.deepEqual(person.questions, [])
  })

  test('a squad asks one time for all agents, also when only a route has packages, and before a login', async () => {
    const project = createFolder({
      [sessionFile('dev')]: PLAIN,
      '.asm/squads/shop.squad.yml': 'agents: { ada: { session_type: dev, provider: { command: ["false"] } }, bob: { session_type: dev, provider: { command: ["false"] }, route: [{ when: { hard: true }, set: { apm_commands: ["true"] } }] } }\n',
    })
    const person = createPerson(() => false)
    await assert.rejects(new SquadRunner(new SquadFile(project, 'shop', project)).start(['ada', 'bob'], person), /Nothing started/)
    assert.equal(person.questions.length, 1)
    assert.match(person.questions[0]!, /needs the program apm/)
  })
})

describe('a missing apm without a terminal', { concurrency: 2 }, () => {
  const worker = 'provider: { command: ["false"] }\nidentity: RS-1\nsession_type: dev\nroute: [{ when: { hard: true }, set: { apm_commands: ["true"] } }]\n'
  const commands: [string, string, string[]][] = [
    ['asm session new', WITH_PACKAGES, ['session', 'new', 'dev', '--prompt', 'x']],
    ['asm run, for a route with packages', PLAIN, ['run', 'w']],
  ]
  for (const [name, settings, args] of commands) {
    test(`${name} stops with the address of apm, and does not ask for an account`, async () => {
      const project = createFolder({ [sessionFile('dev')]: settings, '.asm/workers/w.yml': worker })
      const { code, stderr } = await runAgent(project, args, withoutAccounts(createPrograms().path))
      assert.equal(code, 1)
      assert.match(stderr, new RegExp(`needs the program apm[^]*${APM_ADDRESS}`))
      assert.doesNotMatch(stderr, /asm login/)
    })
  }
})
