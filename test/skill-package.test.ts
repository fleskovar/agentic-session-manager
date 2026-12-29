import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, describe, test } from 'node:test'
import { parse, stringify } from 'yaml'
import { Templates } from '../src/infrastructure/templates.ts'
import { startFakeModel, type FakeModel } from './fake-model.ts'
import { createSessionProject } from './session-project.ts'
import { createFolder, runAgent, sessionFile } from './support.ts'

// Requirements K3 to K6 of docs/specification.md, with the real apm.

const ROOT = join(import.meta.dirname, '..')
const PACKAGE = join(ROOT, 'packages/asm')
const CLI = join(ROOT, 'src/entry/cli.ts')
const LPM = join(ROOT, 'node_modules/.bin/lpm')
const SKILL = 'skills/asm-conversations/SKILL.md'

type Manifest = { targets?: string[]; dependencies: { apm: string[] } }

/** A project with an empty home folder, so the installed asm is not below the home folder. */
function createProject(files: Record<string, string> = {}) {
  const project = createFolder(files)
  const env = { HOME: createFolder({}) }
  const read = (file: string) => readFileSync(join(project, file), 'utf8')
  return {
    project,
    asm: (...args: string[]) => runAgent(project, ['apm', ...args], env),
    apm: (...args: string[]) => execFileSync('apm', args, { cwd: project, env: { ...process.env, ...env }, encoding: 'utf8', stdio: 'pipe' }),
    has: (file: string) => existsSync(join(project, file)),
    text: () => read('apm.yml'),
    manifest: () => parse(read('apm.yml')) as Manifest,
  }
}

/** An asm in a different folder. The real one is always in the folder of this repository. */
function copyAsm(folder: string): string {
  mkdirSync(folder, { recursive: true })
  for (const part of ['src', 'packages', 'templates', 'package.json']) cpSync(join(ROOT, part), join(folder, part), { recursive: true })
  symlinkSync(join(ROOT, 'node_modules'), join(folder, 'node_modules'))
  return folder
}

function runCopy(asm: string, project: string, home: string, ...args: string[]): { status: number; output: string } {
  try {
    const output = execFileSync(process.execPath, [join(asm, 'src/entry/cli.ts'), 'apm', ...args], { cwd: project, env: { ...process.env, HOME: home }, encoding: 'utf8', stdio: 'pipe' })
    return { status: 0, output }
  } catch (error) {
    const { status, stderr } = error as { status: number; stderr: string }
    return { status, output: stderr }
  }
}

describe('asm apm', { concurrency: 4 }, () => {
  let model: FakeModel
  before(async () => { model = await startFakeModel() })
  after(() => model.close())

  test('K3: the install writes the package of this asm in apm.yml, and the project has its skills', async () => {
    const { asm, manifest, has } = createProject()
    const result = await asm('install', '--target', 'claude')
    assert.equal(result.code, 0, result.stderr)
    assert.deepEqual([manifest().targets, manifest().dependencies.apm], [['claude'], [PACKAGE]])
    assert.ok(has(`.claude/${SKILL}`))
    assert.ok(result.stdout.includes(`apm.yml reads the skills of asm from ${PACKAGE}\n`), result.stdout)
  })

  test('K3: a second install adds its targets to apm.yml and keeps the comments and the other packages', async () => {
    const { asm, manifest, text, has } = createProject({
      'other/apm.yml': 'name: other\nversion: 1.0.0\n',
      'other/.apm/skills/other/SKILL.md': '---\nname: other\ndescription: Other\n---\nOther.\n',
      'apm.yml': '# My packages\nname: shop\nversion: 1.0.0\ntargets: [claude]\ndependencies:\n  apm:\n    - ./other # keep\n',
    })
    const result = await asm('install', '--target', 'cursor,opencode')
    assert.equal(result.code, 0, result.stderr)
    assert.deepEqual([manifest().targets, manifest().dependencies.apm], [['claude', 'cursor', 'opencode'], ['./other', PACKAGE]])
    assert.match(text(), /^# My packages\n/)
    assert.match(text(), /- \.\/other # keep\n/)
    assert.ok(has(`.claude/${SKILL}`))
  })

  test('K3: a session type with the command gives the skills to its agent, and the project does not change', async () => {
    const bin = createFolder({ asm: `#!/bin/sh\nexec "${process.execPath}" "${CLI}" "$@"\n` })
    chmodSync(join(bin, 'asm'), 0o755)
    const base = createSessionProject(model, { settings: 'apm_commands: [asm apm install]\n' })
    base.git('add', '--all')
    const args = ['session', 'new', 'dev', '--prompt', 'prompt-asm-skills']
    const result = await runAgent(base.project, args, { ...base.env, PATH: `${bin}:${process.env.PATH}` })
    assert.equal(result.code, 0, result.stderr)
    assert.match(base.sentText('prompt-asm-skills'), /asm-conversations/)
    assert.doesNotMatch(base.git('status', '--short', '--untracked-files=all'), /apm|skills/)
  })

  test('K3: each ready-made session type runs the command', () => {
    const without = new Templates().sessionTypes().filter((type) => !type.apm_commands.includes('asm apm install'))
    assert.deepEqual(without.map((type) => type.name), [])
  })

  // K8. The planner package of lpm says that the project uses a board, so only a project with a board gets it.
  for (const [name, hasBoard, hasLpm, getsPlanner] of [
    ['product-manager', true, true, true],
    ['technical-product-manager', true, true, true],
    ['technical-product-manager', false, true, false],
    ['technical-product-manager', true, false, false],
    ['supervisor', true, true, false],
  ] as const) {
    test(`K8: ${name} ${hasBoard ? 'with' : 'without'} a board and ${hasLpm ? 'with' : 'without'} lpm gets the skill for conditions${getsPlanner ? ' and the planner package' : ''}`, async () => {
      const bin = createFolder({ asm: `#!/bin/sh\nexec "${process.execPath}" "${CLI}" "$@"\n` })
      chmodSync(join(bin, 'asm'), 0o755)
      symlinkSync(process.execPath, join(bin, 'node'))
      symlinkSync(execFileSync('which', ['apm'], { encoding: 'utf8' }).trim(), join(bin, 'apm'))
      if (hasLpm) symlinkSync(LPM, join(bin, 'lpm'))
      const base = createSessionProject(model)
      const { opencode } = parse(readFileSync(join(base.project, sessionFile('dev')), 'utf8')) as { opencode: object }
      writeFileSync(join(base.project, 'fake.yml'), stringify({ model: 'fake/fake', effort: 'high', apm: [], opencode, setup: [], guardrails: [] }))
      const env = { ...base.env, LPM_HOME: createFolder({}), LPM_BOARD_PATH: '', PATH: `${bin}:/usr/bin:/bin` }
      if (hasBoard) execFileSync(LPM, ['init', '--template', 'scrum', '--prefix', 'T', '--local', '--no-git'], { cwd: base.project, env: { ...process.env, ...env, PATH: process.env.PATH }, stdio: 'pipe' })
      const prompt = `prompt-${name}-${hasBoard}-${hasLpm}`
      const result = await runAgent(base.project, ['session', 'new', name, '--prompt', prompt, '-of', 'fake.yml'], env)
      assert.equal(result.code, 0, result.stderr)
      const text = base.sentText(prompt)
      assert.deepEqual([text.includes('asm-conditions'), text.includes('lpm-planning')], [true, getsPlanner])
    })
  }

  test('K4: the path starts with "~/" below the home folder, and with "./" in the project', () => {
    const home = createFolder({ 'shop/a.txt': '' })
    const project = join(home, 'shop')
    const installed = (asm: string) => {
      const { status, output } = runCopy(asm, project, home, 'install', '--target', 'claude')
      assert.equal(status, 0, output)
      return (parse(readFileSync(join(project, 'apm.yml'), 'utf8')) as Manifest).dependencies.apm
    }
    assert.deepEqual(installed(copyAsm(join(home, 'tools/asm'))), ['~/tools/asm/packages/asm'])
    assert.deepEqual(installed(copyAsm(join(project, 'tools/asm'))), ['./tools/asm/packages/asm'])
  })

  for (const place of ['_npx', '.cache', 'Caches']) {
    test(`K4: an asm in the temporary cache "${place}" does not install its skills`, () => {
      const home = createFolder({ 'shop/a.txt': '' })
      const { status, output } = runCopy(copyAsm(join(home, place, 'x/asm')), join(home, 'shop'), home, 'install', '--target', 'claude')
      assert.equal(status, 1)
      assert.match(output, /temporary cache/)
      assert.equal(existsSync(join(home, 'shop/apm.yml')), false)
    })
  }

  for (const isDeleted of [false, true]) {
    test(`K5: an install replaces the package of an earlier asm${isDeleted ? ' that is deleted' : ''}`, async () => {
      const { asm, apm, manifest, has } = createProject()
      const old = join(createFolder({}), 'packages/asm')
      cpSync(PACKAGE, old, { recursive: true })
      mkdirSync(join(old, '.apm/skills/asm-old'))
      writeFileSync(join(old, '.apm/skills/asm-old/SKILL.md'), '---\nname: asm-old\ndescription: Old\n---\nOld.\n')
      apm('install', old, '--target', 'claude')
      assert.ok(has('.claude/skills/asm-old/SKILL.md'))
      if (isDeleted) rmSync(old, { recursive: true })
      const result = await asm('install')
      assert.equal(result.code, 0, result.stderr)
      assert.deepEqual(manifest().dependencies.apm, [PACKAGE])
      assert.deepEqual([has(`.claude/${SKILL}`), has('.claude/skills/asm-old')], [true, false])
    })
  }

  test('K5: an install with an unknown target fails and keeps the earlier install', async () => {
    const { asm, apm, text, has } = createProject()
    const old = join(createFolder({}), 'packages/asm')
    cpSync(PACKAGE, old, { recursive: true })
    apm('install', old, '--target', 'claude')
    const earlier = text()
    const result = await asm('install', '--target', 'no-such-harness')
    assert.equal(result.code, 1)
    assert.match(result.stderr, /no-such-harness/)
    assert.equal(text(), earlier)
    assert.ok(has(`.claude/${SKILL}`))
  })

  test('K3: with no target, apm finds the harness in the project', async () => {
    const { asm, has } = createProject({ 'CLAUDE.md': 'Hello\n' })
    const result = await asm('install')
    assert.equal(result.code, 0, result.stderr)
    assert.ok(has(`.claude/${SKILL}`))
  })

  test('K3: with no target and no harness, the install stops and names --target', async () => {
    const { asm, has } = createProject()
    const result = await asm('install')
    assert.equal(result.code, 1)
    assert.match(result.stderr, /asm apm install --target claude/)
    assert.equal(has('apm.yml'), false)
  })

  test('K3: an apm.yml that is not correct YAML is an error with the name of the file', async () => {
    const { asm, text } = createProject({ 'apm.yml': 'name: [\n' })
    const result = await asm('install', '--target', 'claude')
    assert.equal(result.code, 1)
    assert.match(result.stderr, /^Cannot read .*apm\.yml: /)
    assert.equal(text(), 'name: [\n')
  })

  test('K6: the uninstall removes the skills and the entry in apm.yml', async () => {
    const { asm, manifest, has } = createProject()
    assert.equal((await asm('install', '--target', 'claude')).code, 0)
    const result = await asm('uninstall')
    assert.equal(result.code, 0, result.stderr)
    assert.deepEqual([manifest().dependencies.apm ?? [], has('.claude/skills/asm-conversations')], [[], false])
    assert.ok(existsSync(join(PACKAGE, 'apm.yml')))
  })

  test('K6: an uninstall without an installed package is an error', async () => {
    const { asm } = createProject()
    const result = await asm('uninstall')
    assert.equal(result.code, 1)
    assert.match(result.stderr, /apm\.yml .*has no package of asm/)
  })
})
