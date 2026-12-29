import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, describe, test } from 'node:test'
import { parse } from 'yaml'
import { startFakeModel, type FakeModel } from './fake-model.ts'
import { createSessionProject } from './session-project.ts'
import { createFolder, runAgent, sessionFile } from './support.ts'

// Requirements K1, K2 and K7 of docs/specification.md, with the real apm and the real OpenCode.

const PACKAGE = join(import.meta.dirname, '../packages/asm')
const SCRIPT = join(PACKAGE, '.apm/skills/asm-conversations/scripts/read-conversation.mjs')
const BIN = join(import.meta.dirname, '../node_modules/.bin')
const SKILLS = join(PACKAGE, '.apm/skills')
const SQUAD_SKILLS = ['asm-assign-tickets', 'asm-conditions', 'asm-help-developer', 'asm-review-feature', 'asm-set-up-squad']

const skillText = (name: string) => readFileSync(join(SKILLS, name, 'SKILL.md'), 'utf8')
const templateText = (name: string) => readFileSync(join(import.meta.dirname, '../templates', sessionFile(name)), 'utf8')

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

  test('K1: each skill has the name of its folder, and the name starts with "asm-"', () => {
    for (const folder of readdirSync(SKILLS)) {
      const [, header = ''] = skillText(folder).split('---\n')
      const { name, description } = parse(header) as { name: string; description: string }
      assert.equal(name, folder)
      assert.match(name, /^asm-/)
      assert.match(description, /\bUse (it )?when\b/, name)
    }
  })

  test('K7: a project gets the skills for a squad', () => {
    const project = createFolder({})
    execFileSync('apm', ['install', PACKAGE, '--target', 'claude'], { cwd: project, stdio: 'pipe' })
    assert.deepEqual(readdirSync(join(project, '.claude/skills')).sort(), ['asm-conversations', ...SQUAD_SKILLS].sort())
  })

  test('K7: the types of a squad name skills of this package, and need no other package for them', () => {
    const named = (text: string) => text.match(/\basm-[a-z]+(-[a-z]+)*\b/g) ?? []
    assert.deepEqual(named(templateText('supervisor')).sort(), ['asm-assign-tickets', 'asm-review-feature'])
    const texts = [templateText('supervisor'), templateText('senior-developer'), ...readdirSync(SKILLS).map(skillText)]
    for (const name of texts.flatMap(named)) assert.ok(existsSync(join(SKILLS, name)), name)
    for (const text of texts) assert.doesNotMatch(text, /agent-orchestrator/)
  })

  test('K7: each asm command in the skills is in the help text of asm', async () => {
    const { stdout } = await runAgent(createFolder({}), ['--help'])
    const commands = SQUAD_SKILLS.flatMap((name) => skillText(name).match(/(?<=^|`)asm [a-z]+( (new|up|list|add|install)\b)?/gm) ?? [])
    assert.ok(commands.includes('asm squad new') && commands.includes('asm squad up') && commands.includes('asm login'), commands.join())
    for (const command of commands) assert.ok(stdout.includes(`  ${command} `) || stdout.includes(`  ${command}\n`), command)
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
