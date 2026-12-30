import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { createFolder, runAgent, sessionFile } from './support.ts'

// Requirements H3, H4, H7, H15 and H43 of docs/specification.md. Only one test needs apm.

const SETTINGS = '.claude/settings.local.json'
const OWN_RULE = '.claude/rules/asm-session/asm-session-type.md'
const STOP = `--import=${join(import.meta.dirname, 'stop-at-change.ts')}`

const type = (name: string, more = '') => ({ [sessionFile(name)]: `model: anthropic/some-model\ninstructions: TEXT-OF-${name}\n${more}` })

function createProject(files: Record<string, string> = {}) {
  const project = createFolder({ ...type('one'), ...type('two'), ...files })
  const home = createFolder({ '.claude.json': '{\n  "projects": {\n    "/other": {\n      "x": 1\n    }\n  }\n}\n' })
  // This PATH has git, but not claude. Each command is thus faster.
  const env = { HOME: home, CLAUDE_CONFIG_DIR: '', LPM_BOARD_PATH: '', GIT_CONFIG_GLOBAL: '/dev/null', PATH: '/usr/bin:/bin' }
  execFileSync('git', ['init', '--quiet'], { cwd: project, env: { ...process.env, ...env } })
  const asmIn = (folder: string, args: string[], more: Record<string, string> = {}) => runAgent(folder, ['claude', 'session', ...args], { ...env, ...more })
  const asm = (args: string[], more: Record<string, string> = {}) => asmIn(project, args, more)
  const store = join(home, '.asm/claude')
  return {
    project,
    asm,
    asmIn,
    /** Kills the command before the change with this number. Returns false when the command has fewer changes. */
    asmStoppedAt: async (change: number, args: string[]) => {
      const { code } = await asm(args, { NODE_OPTIONS: STOP, STOP_AT: String(change) })
      // The lock of Claude Code has a time limit of 30 seconds. An old lock makes the test faster than a wait.
      const lock = join(home, '.claude.json.lock')
      if (existsSync(lock)) utimesSync(lock, 0, 0)
      return code !== 0
    },
    /** Each file of the person, and each file that asm could forget. */
    contents: () => ({
      ...filesOf(project, '.claude'),
      ...filesOf(home, ''),
      exclude: readFileSync(join(project, '.git/info/exclude'), 'utf8'),
    }),
    /** The folders of prepared sessions, active or not. */
    prepared: () => (existsSync(store) ? readdirSync(store, { recursive: true, encoding: 'utf8' }).filter((path) => /^[^/]+\/session-[^/]+$/.test(path)) : []),
  }
}

/** A command that stops, and the situation before it. */
interface Crash {
  stopped: string[]
  active?: string
  files: Record<string, string>
}

/** The number of stops that a test checks at the same time. */
const AT_ONCE = 4

type Project = ReturnType<typeof createProject>

function filesOf(root: string, folder: string): Record<string, string> {
  if (!existsSync(join(root, folder))) return {}
  const entries = readdirSync(join(root, folder), { recursive: true, withFileTypes: true })
  // The empty lock file stays, because a different command can wait for it.
  const files = entries.filter((entry) => entry.isFile() && !entry.name.endsWith('.lock')).map(({ parentPath, name }) => join(parentPath, name))
  return Object.fromEntries(files.map((path) => [path, readFileSync(path, 'utf8')]))
}

async function assertActive({ asm, project, prepared }: Project, name: string): Promise<void> {
  const { stdout } = await asm(['status'])
  assert.equal(stdout, `Session type: ${name}\n`)
  assert.match(readFileSync(join(project, OWN_RULE), 'utf8'), new RegExp(`TEXT-OF-${name}`))
  const settings = JSON.parse(readFileSync(join(project, SETTINGS), 'utf8')) as { permissions: { additionalDirectories: string[] } }
  assert.equal(settings.permissions.additionalDirectories.filter((folder) => folder.includes('/.asm/claude/')).length, 1)
  assert.equal(prepared().length, 1)
}

describe('change of the session type in Claude Code', { concurrency: 2 }, () => {
  test('H3, H7: new replaces the active type, and tells the person to start a new conversation', async () => {
    const project = createProject()
    const before = project.contents()
    assert.equal((await project.asm(['new', 'one'])).code, 0)
    const { code, stdout } = await project.asm(['new', 'two'])
    assert.equal(code, 0)
    assert.match(stdout, /new conversation/i)
    await assertActive(project, 'two')
    assert.equal((await project.asm(['end'])).code, 0)
    assert.deepEqual(project.contents(), before)
  })

  test('H3: new with the active type installs the present file of the type', async () => {
    const project = createProject()
    assert.equal((await project.asm(['new', 'one'])).code, 0)
    writeFileSync(join(project.project, sessionFile('one')), 'model: anthropic/some-model\ninstructions: TEXT-OF-one CHANGED\n')
    assert.equal((await project.asm(['new', 'one'])).code, 0)
    await assertActive(project, 'one')
    assert.match(readFileSync(join(project.project, OWN_RULE), 'utf8'), /CHANGED/)
  })

  const failures = { 'a setup command': 'setup: [exit 3]\n', 'a package command': 'apm_commands: [exit 3]\n' }
  for (const [name, setting] of Object.entries(failures)) {
    test(`H4: when ${name} fails, the earlier type stays active and complete`, async () => {
      const project = createProject(type('broken', setting))
      assert.equal((await project.asm(['new', 'one'])).code, 0)
      const before = project.contents()
      // A type with a package command needs apm.
      const { code, stderr } = await project.asm(['new', 'broken'], { PATH: process.env.PATH ?? '' })
      assert.equal(code, 1)
      assert.match(stderr, /exit code 3/)
      assert.deepEqual(project.contents(), before)
      await assertActive(project, 'one')
    })
  }

  test('H15: two commands at the same time leave one complete session', async () => {
    const project = createProject(type('slow', 'setup: [sleep 1]\n'))
    const before = project.contents()
    const slow = project.asm(['new', 'slow'])
    const results = await Promise.all([slow, project.asm(['new', 'one']), project.asm(['new', 'two'])])
    assert.deepEqual(results.map(({ code }) => code), [0, 0, 0], results.map(({ stderr }) => stderr).join('\n'))
    assert.match(results.map(({ stderr }) => stderr).join('\n'), /waits/)
    const { stdout } = await project.asm(['status'])
    await assertActive(project, /Session type: (\w+)/.exec(stdout)?.[1] ?? '')
    assert.equal((await project.asm(['end'])).code, 0)
    assert.deepEqual(project.contents(), before)
  })

  test('H15: end waits for a new that runs, then removes its session and names it', async () => {
    const project = createProject(type('slow', 'setup: [sleep 2]\n'))
    const before = project.contents()
    const slow = project.asm(['new', 'slow'])
    while (project.prepared().length === 0) await sleep(50)
    const { code, stdout, stderr } = await project.asm(['end'])
    assert.equal(code, 0)
    assert.match(stdout + stderr, /Removed the session type "slow"/)
    assert.doesNotMatch(stdout, /no active session/)
    assert.equal((await slow).code, 0)
    assert.deepEqual(project.contents(), before)
  })

  test('H43: after a stop at any change, the next "end" removes the rest of the session of a deleted worktree', async () => {
    const check = async (change: number): Promise<boolean> => {
      const project = createProject()
      const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], { cwd: project.project, stdio: 'pipe' })
      git('add', '--all')
      git('commit', '--quiet', '--message', 'Start')
      const before = project.contents()
      const worktree = join(createFolder({}), 'other')
      git('worktree', 'add', '--quiet', worktree)
      assert.equal((await project.asmIn(worktree, ['new', 'one'])).code, 0)
      git('worktree', 'remove', '--force', worktree)
      const isStopped = await project.asmStoppedAt(change, ['end'])
      assert.equal((await project.asm(['end'])).code, 0)
      assert.deepEqual(project.contents(), before, `change ${change}`)
      assert.deepEqual(project.prepared(), [], `change ${change}`)
      return isStopped
    }
    let first = 1
    while (!(await Promise.all(Array.from({ length: AT_ONCE }, (_, index) => check(first + index)))).includes(false)) first += AT_ONCE
    assert.ok(first > 5, `The command has only ${first} changes or a few more, so the test did not count them.`)
  })

  const OWN_SETTINGS = '{\n  "permissions": {\n    "additionalDirectories": [\n      "/mine"\n    ]\n  }\n}\n'
  const crashes: Crash[] = [
    { stopped: ['new', 'one'], files: {} },
    { stopped: ['new', 'one'], files: { [SETTINGS]: OWN_SETTINGS } },
    { stopped: ['new', 'two'], active: 'one', files: {} },
    { stopped: ['end'], active: 'one', files: { [SETTINGS]: OWN_SETTINGS } },
  ]
  // "end" must work directly after the stop, and also after a "new" that repairs the session.
  const repairs = [{ name: 'end', commands: [['end']] }, { name: 'new', commands: [['new', 'two'], ['end']] }]
  const cases = crashes.flatMap((crash) => repairs.map((repair) => ({ ...crash, ...repair })))
  for (const { stopped, active, files, name, commands } of cases) {
    const situation = `"${stopped.join(' ')}"${active ? ` with the active type ${active}` : ''}${files[SETTINGS] ? ' and own settings' : ''}`
    test(`H15: after a stop of ${situation} at any change, "${name}" removes all of it`, async () => {
      /** Returns false when the command has fewer changes than this number. */
      const check = async (change: number): Promise<boolean> => {
        const project = createProject(files)
        const before = project.contents()
        if (active) assert.equal((await project.asm(['new', active])).code, 0)
        const isStopped = await project.asmStoppedAt(change, stopped)
        for (const command of commands) {
          const { code, stderr } = await project.asm(command)
          assert.equal(code, 0, `change ${change}: ${stderr}`)
          if (command[0] === 'new') await assertActive(project, 'two')
        }
        assert.deepEqual(project.contents(), before, `change ${change}`)
        assert.deepEqual(project.prepared(), [], `change ${change}`)
        return isStopped
      }
      let first = 1
      while (!(await Promise.all(Array.from({ length: AT_ONCE }, (_, index) => check(first + index)))).includes(false)) first += AT_ONCE
      assert.ok(first > 5, `The command has only ${first} changes or a few more, so the test did not count them.`)
    })
  }
})
