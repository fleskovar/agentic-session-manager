import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, describe, test } from 'node:test'
import { parse } from 'yaml'
import { startFakeModel, type FakeModel } from './fake-model.ts'
import { createSessionProject } from './session-project.ts'
import { createFolder } from './support.ts'

// Requirements K1 and K2 of docs/specification.md, with the real apm and the real OpenCode.

const PACKAGE = join(import.meta.dirname, '../packages/asm')
const SCRIPT = join(PACKAGE, '.apm/skills/asm-conversations/scripts/read-conversation.mjs')
const BIN = join(import.meta.dirname, '../node_modules/.bin')

describe('the package of asm', { concurrency: 3 }, () => {
  let model: FakeModel
  before(async () => { model = await startFakeModel() })
  after(() => model.close())

  function createProject(settings = '') {
    const base = createSessionProject(model, { settings, files: { 'a.txt': 'TEXT-OF-THE-FILE\n' } })
    const env = { ...process.env, ...base.env, PATH: `${BIN}:${process.env.PATH}` }
    const lastId = () => (parse(readFileSync(join(base.project, '.asm/conversations/index.yml'), 'utf8')) as { id: string }[])[0]?.id ?? ''
    const read = (...args: string[]) => spawnSync(process.execPath, [SCRIPT, ...args], { env, encoding: 'utf8' })
    return { ...base, lastId, read }
  }

  test('K1: apm installs the skill in a project, finds no problem, and removes the skill', () => {
    const project = createFolder({})
    const apm = (...args: string[]) => execFileSync('apm', args, { cwd: project, encoding: 'utf8', stdio: 'pipe' })
    const skill = join(project, '.claude/skills/asm-conversations')
    execFileSync('git', ['init', '--quiet'], { cwd: project })
    apm('install', PACKAGE, '--target', 'claude')
    assert.ok(existsSync(join(skill, 'SKILL.md')) && existsSync(join(skill, 'scripts/read-conversation.mjs')))
    const [, header = ''] = readFileSync(join(skill, 'SKILL.md'), 'utf8').split('---\n')
    assert.match((parse(header) as { description: string }).description, /^Find and read earlier agent conversations/)
    apm('audit')
    apm('uninstall', PACKAGE)
    assert.equal(existsSync(skill), false)
  })

  test('K1: a session type gives the skill to its agent', async () => {
    const { run, sentText } = createProject(`apm: ["${PACKAGE}"]\n`)
    const result = await run('prompt-skill')
    assert.equal(result.code, 0, result.stderr)
    assert.match(sentText('prompt-skill'), /asm-conversations/)
  })

  test('K2: an agent reads an earlier conversation: the texts, and one line for each tool call', async () => {
    const { run, lastId } = createProject()
    assert.equal((await run('READ a.txt')).code, 0)
    const command = `PATH=${BIN}:$PATH node ${SCRIPT} ${lastId()}`
    const result = await run(`RUN ${command}`)
    assert.equal(result.code, 0, result.stderr)
    const text = JSON.parse(model.toolResult(command)) as string
    assert.match(text, /^# done\n/)
    assert.match(text, /## Person[^\n]*\n\nREAD a\.txt\n/)
    assert.match(text, /\n- read: \{"path":"a\.txt"\}\n/)
    assert.match(text, /## Agent[^\n]*\n\ndone\n/)
    assert.doesNotMatch(text, /TEXT-OF-THE-FILE/)
  })

  test('K2: the call of a sub-agent names its conversation, and the script can read it', async () => {
    const { run, lastId, read } = createProject()
    assert.equal((await run('DELEGATE general READ a.txt')).code, 0)
    const [, child = ''] = /\n- subagent: .* -> (ses_\w+)\n/.exec(read(lastId()).stdout) ?? []
    assert.match(read(child).stdout, /\n- read: \{"path":"a\.txt"\}\n/)
  })

  test('K2: an id that this computer does not have is an error that names the id, and no service stays', () => {
    const { read, env } = createProject()
    const { status, stdout, stderr } = read('ses_absent')
    assert.deepEqual([status, stdout], [1, ''])
    assert.match(stderr, /ses_absent.*different computer/s)
    assert.equal(existsSync(join(env.HOME, '.local/state/opencode/service.json')), false)
  })

  test('K2: without an id, the script prints its usage', () => {
    const { read } = createProject()
    const { status, stderr } = read()
    assert.equal(status, 1)
    assert.match(stderr, /Usage: node .*read-conversation\.mjs <id>/)
  })
})
