import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync, rmSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, describe, test } from 'node:test'
import { startFakeModel, type FakeModel } from './fake-model.ts'
import { createSessionProject } from './session-project.ts'
import { createFolder, runAgent } from './support.ts'

// Requirement N1 of docs/specification.md: lpm is optional.

/** Gives the ticket of tickets.json for this agent one time, and writes the other calls to calls.jsonl. */
const PROVIDER = `
const fs = require('node:fs')
const operation = process.argv.at(-1)
const input = JSON.parse(fs.readFileSync(0, 'utf8'))
const taken = __dirname + '/taken-by-' + input.identity
if (operation !== 'next') {
  fs.appendFileSync(__dirname + '/calls.jsonl', JSON.stringify({ operation, ...input }) + '\\n')
  console.log('{}')
} else {
  const ticket = fs.existsSync(taken) ? undefined : JSON.parse(fs.readFileSync(__dirname + '/tickets.json', 'utf8'))[input.identity]
  fs.writeFileSync(taken, '')
  console.log(JSON.stringify({ ticket: ticket ?? null }))
}
`

/** The prompt of a ticket is a command for the scripted model. */
function createProvider(prompts: Record<string, string>) {
  const tickets = Object.fromEntries(Object.entries(prompts).map(([agent, prompt], index) => [agent, { id: `A-${index + 1}`, title: `For ${agent}`, prompt, turns: 1 }]))
  const folder = createFolder({ 'provider.cjs': PROVIDER, 'tickets.json': JSON.stringify(tickets), 'calls.jsonl': '' })
  const calls = () => readFileSync(join(folder, 'calls.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line) as Record<string, unknown>)
  return { command: `[node, ${join(folder, 'provider.cjs')}]`, calls }
}

describe('asm on a computer without lpm', { concurrency: 4 }, () => {
  let model: FakeModel
  before(async () => { model = await startFakeModel() })
  after(() => model.close())

  /** The project has a file of a board, because another person of the team can use lpm. */
  function createProject(files: Record<string, string> = {}) {
    const base = createSessionProject(model, { files: { '.lpm/config.yml': 'name: shop\n', ...files } })
    base.git('add', '--all')
    base.git('commit', '--quiet', '--message', 'start')
    const bin = createFolder({})
    symlinkSync(process.execPath, join(bin, 'node'))
    const env = { ...base.env, PATH: `${bin}:/usr/bin:/bin` }
    assert.throws(() => execFileSync('lpm', ['--version'], { env, stdio: 'ignore' }), /ENOENT/)
    return { ...base, asm: (...args: string[]) => runAgent(base.project, args, env) }
  }

  const worker = (command: string) => ({ '.asm/workers/night.yml': `session_type: dev\nidentity: bot\nprovider: { command: ${command} }\npoll_interval: 1s\nidle_timeout: 1s\n` })

  test('N1: the commands that need no board work', async () => {
    const { asm } = createProject()
    for (const args of [['--help'], ['session', 'list'], ['session', 'templates'], ['stats']]) {
      const { code, stderr } = await asm(...args)
      assert.equal(code, 0, `${args.join(' ')}: ${stderr}`)
    }
  })

  test('N1: a session works', async () => {
    const { asm, sentText } = createProject()
    const { code, stderr } = await asm('session', 'new', 'dev', '--prompt', 'prompt-without-lpm')
    assert.equal(code, 0, stderr)
    assert.match(sentText('prompt-without-lpm'), /prompt-without-lpm/)
  })

  test('N1: a worker with a different provider does its ticket', async () => {
    const { command } = createProvider({ bot: 'RUN echo one > one.txt' })
    const { asm, git } = createProject(worker(command))
    const { code, stderr } = await asm('run', 'night')
    assert.equal(code, 0, stderr)
    assert.equal(git('log', '--format=%s'), 'A-1: For bot\nstart\n')
  })

  test('N1: a worker with the lpm provider stops and names the command that installs lpm', async () => {
    const { asm } = createProject(worker('[asm, provider, lpm]'))
    const { code, stderr } = await asm('run', 'night')
    assert.equal(code, 1)
    assert.match(stderr, /npm install --global light-plan/)
    assert.doesNotMatch(stderr, /tries again|^\s+at /m)
  })
  test('N3: a squad with a different provider starts without a board, and the provider gets the names of the squad file', async () => {
    const { command, calls } = createProvider({ ada: 'RUN echo one > one.txt', grace: 'HELP which format', eve: 'HELP which color' })
    const agent = (settings: string) => `{ session_type: dev, provider: { command: ${command} }, poll_interval: 1s, idle_timeout: 1s, ${settings} }`
    const squad = `agents:\n  ada: ${agent('role: Builder')}\n  grace: ${agent('escalate: ada')}\n  eve: ${agent('escalate: Ana')}\n`
    const { asm, git, project } = createProject({ '.asm/squads/shop.squad.yml': squad })
    rmSync(join(project, '.lpm'), { recursive: true })
    git('commit', '--all', '--quiet', '--message', 'no board')
    const { code, stderr } = await asm('squad', 'up', 'shop')
    assert.equal(code, 0, stderr)
    assert.equal(git('log', '--format=%s', '-1', 'ada'), 'A-1: For ada\n')
    const results = Object.fromEntries(calls().map(({ operation, identity, escalate }) => [identity, [operation, escalate]]))
    assert.deepEqual(results, {
      ada: ['complete', undefined],
      grace: ['fail', { to: 'ada', kind: 'agent', support_ticket: true }],
      eve: ['fail', { to: 'Ana', kind: 'person', support_ticket: false }],
    })
  })

  test('N3: a squad with one agent of the lpm provider needs lpm', async () => {
    const { command } = createProvider({})
    const squad = `agents:\n  ada: { session_type: dev, provider: { command: ${command} } }\n  grace: { session_type: dev, provider: { command: [asm, provider, lpm] } }\n`
    const { asm } = createProject({ '.asm/squads/shop.squad.yml': squad })
    const { code, stderr } = await asm('squad', 'up', 'shop')
    assert.equal(code, 1)
    assert.match(stderr, /npm install --global light-plan/)
  })
})
