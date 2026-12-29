import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, describe, test } from 'node:test'
import { startFakeModel, type FakeModel } from './fake-model.ts'
import { createSessionProject } from './session-project.ts'
import { createFolder, runAgent } from './support.ts'

// Requirement N1 of docs/specification.md: lpm is optional.

/** Gives one ticket. The folder of the worker does not change, so the file "done" is next to the program. */
const PROVIDER = `
const fs = require('node:fs')
const done = __dirname + '/done'
const isNext = process.argv.at(-1) === 'next'
if (!isNext) fs.writeFileSync(done, '')
console.log(JSON.stringify(isNext ? { ticket: fs.existsSync(done) ? null : { id: 'A-1', title: 'First', prompt: 'RUN echo one > one.txt' } } : {}))
`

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
    const provider = join(createFolder({ 'provider.cjs': PROVIDER }), 'provider.cjs')
    const { asm, git } = createProject(worker(`[node, ${provider}]`))
    const { code, stderr } = await asm('run', 'night')
    assert.equal(code, 0, stderr)
    assert.equal(git('log', '--format=%s'), 'A-1: First\nstart\n')
  })

  test('N1: a worker with the lpm provider stops and names the command that installs lpm', async () => {
    const { asm } = createProject(worker('[asm, provider, lpm]'))
    const { code, stderr } = await asm('run', 'night')
    assert.equal(code, 1)
    assert.match(stderr, /npm install --global light-plan/)
    assert.doesNotMatch(stderr, /tries again|^\s+at /m)
  })
})
