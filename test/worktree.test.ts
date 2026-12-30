import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, lstatSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, describe, test } from 'node:test'
import type { SessionRecord } from '../src/infrastructure/records.ts'
import { startFakeModel, type FakeModel } from './fake-model.ts'
import { createSessionProject } from './session-project.ts'
import { createFolder, runAgent } from './support.ts'

// Requirements T1, T2, R1 and R2 of docs/specification.md.

const SETTINGS = `worktree:
  folder: worktrees
  link: [node_modules]
  copy: [.env]
  run: ["echo run >> commands.txt"]
  install: ["echo install >> commands.txt"]
`

let model: FakeModel
before(async () => { model = await startFakeModel() })
after(() => model.close())

function createProject({ config = SETTINGS, settings = '', ignored = '' } = {}) {
  const base = createSessionProject(model, {
    settings,
    files: {
      '.gitignore': `node_modules/\n.env\ncommands.txt\nworktrees/\n${ignored}`,
      '.asm/config.yml': config,
      '.asm/guardrails/ok/guardrail.yml': 'use: command\noptions: { run: "true" }\n',
      'a.txt': 'a',
      '.env': 'KEY=1',
      'node_modules/library/index.js': 'library',
    },
  })
  base.git('add', '--all')
  base.git('commit', '--quiet', '--message', 'start')
  const path = (...parts: string[]) => join(base.project, ...parts)
  return { ...base, path, tree: (...parts: string[]) => path('worktrees/one', ...parts) }
}

describe('worktrees', { concurrency: 4 }, () => {
  test('T1: a new worktree has the links, the copies and the result of the commands, and it is clean', async () => {
    const { agent, git, path, tree } = createProject()
    const { code, stdout, stderr } = await agent('worktree', 'new', 'one')

    assert.equal(code, 0, stderr)
    assert.equal(stdout.trim(), tree())
    assert.ok(lstatSync(tree('node_modules')).isSymbolicLink())
    assert.equal(readFileSync(tree('node_modules/library/index.js'), 'utf8'), 'library')
    assert.ok(lstatSync(tree('.env')).isFile())
    assert.equal(readFileSync(tree('commands.txt'), 'utf8'), 'run\n')
    assert.equal(git('-C', tree(), 'status', '--porcelain'), '')
    assert.equal(git('-C', tree(), 'branch', '--show-current').trim(), 'one')
    // A change of the copy does not change the first project.
    writeFileSync(tree('.env'), 'KEY=2')
    assert.equal(readFileSync(path('.env'), 'utf8'), 'KEY=1')
  })

  test('T1: a new worktree of a submodule is beside the submodule, and not in the data of git', async () => {
    const { env, project } = createProject({ config: '' })
    const outer = createFolder({})
    for (const args of [['init', '--quiet'], ['-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'add', project, 'inner']]) execFileSync('git', args, { cwd: outer, stdio: 'pipe' })
    const { code, stdout, stderr } = await runAgent(join(outer, 'inner'), ['worktree', 'new', 'one'], env)
    assert.equal(code, 0, stderr)
    assert.equal(stdout.trim(), join(outer, 'inner-worktrees/one'))
  })

  test('T2: --no-link links and copies nothing, and runs the installation', async () => {
    const { agent, tree } = createProject()
    const { code, stderr } = await agent('worktree', 'new', 'one', '--no-link')
    assert.equal(code, 0, stderr)
    assert.equal(existsSync(tree('node_modules')), false)
    assert.equal(existsSync(tree('.env')), false)
    assert.equal(readFileSync(tree('commands.txt'), 'utf8'), 'install\nrun\n')
  })

  test('a failed command deletes the new worktree, and the linked folder of the project stays', async () => {
    const { agent, git, path, tree } = createProject({ config: SETTINGS.replace('echo run >> commands.txt', 'exit 3') })
    const { code, stderr } = await agent('worktree', 'new', 'one')
    assert.equal(code, 1)
    assert.match(stderr, /exit code 3/)
    assert.equal(existsSync(tree()), false)
    assert.equal(git('branch', '--list', 'one'), '')
    assert.equal(readFileSync(path('node_modules/library/index.js'), 'utf8'), 'library')
  })

  test('an existing folder and an invalid path or name stop the command', async () => {
    const { agent, path } = createProject()
    await agent('worktree', 'new', 'one')
    assert.match((await agent('worktree', 'new', 'one')).stderr, /exists already/)
    assert.match((await agent('worktree', 'new', 'a..b')).stderr, /not a valid name/)
    writeFileSync(path('.asm/config.yml'), 'worktree: { link: [../other] }\n')
    assert.match((await agent('worktree', 'new', 'two')).stderr, /inside the project/)
  })

  test('--worktree works in the worktree, and a second session uses it again', async () => {
    const { run, path, tree } = createProject()
    const first = await run('RUN echo 1 >> made.txt', '--worktree', 'one')
    assert.equal(first.code, 0, first.stderr)
    await run('RUN echo 2 >> made.txt', '--worktree', 'one')
    assert.equal(readFileSync(tree('made.txt'), 'utf8'), '1\n2\n')
    assert.equal(existsSync(path('made.txt')), false)
  })

  test('a session that starts in a worktree without settings uses the settings of the main worktree and works there', async () => {
    const { agent, env, path, tree } = createProject({ ignored: '.asm/\n' })
    await agent('worktree', 'new', 'one')
    assert.equal(existsSync(tree('.asm')), false)
    const { runAgent } = await import('./support.ts')
    const { code, stderr } = await runAgent(tree(), ['session', 'new', 'dev', '--prompt', 'RUN echo x > here.txt'], env)
    assert.equal(code, 0, stderr)
    assert.ok(existsSync(tree('here.txt')))
    assert.equal(existsSync(path('here.txt')), false)
  })

  test('W6: a worker with --worktree can start when the project has uncommitted changes, and it calls the provider in the project', async () => {
    const { agent, git, path, tree } = createProject()
    writeFileSync(path('draft.txt'), 'mine')
    writeFileSync(path('worker.yml'), 'session_type: dev\nidentity: bot\npoll_interval: 1s\nidle_timeout: 1s\nprovider: { command: [node, provider.cjs] }\n')
    writeFileSync(path('provider.cjs'), `const fs = require('node:fs')
const isFirst = process.argv[2] === 'next' && !fs.existsSync('used')
if (isFirst) fs.writeFileSync('used', '')
console.log(JSON.stringify({ ticket: isFirst ? { id: 'T-1', title: 'Title', prompt: 'RUN echo y > y.txt' } : null }))`)
    const { code, stderr } = await agent('run', path('worker.yml'), '--worktree', 'one')

    assert.equal(code, 0, stderr)
    assert.equal(git('log', '-1', '--format=%s', 'one').trim(), 'T-1: Title')
    assert.equal(git('show', '--name-only', '--format=', 'one').trim(), 'y.txt')
    assert.equal(git('log', '-1', '--format=%s', 'main').trim(), 'start')
    assert.ok(existsSync(path('used')))
    assert.equal(existsSync(tree('used')), false)
  })
})

describe('records', { concurrency: 4 }, () => {
  test('R1: a session adds one record outside the project, with the sum of its usage', async () => {
    const { env, run, git, temporary } = createProject({ settings: 'effort: high\nguardrails: [ok]\n' })
    const { code, stderr } = await run('RUN echo hi')
    assert.equal(code, 0, stderr)

    const folder = join(env.HOME, '.local/state/agentic-session-manager')
    const lines = readFileSync(join(folder, 'sessions.jsonl'), 'utf8').trim().split('\n')
    assert.equal(lines.length, 1)
    const record = JSON.parse(lines[0] ?? '') as SessionRecord
    assert.deepEqual([record.session_type, record.model, record.effort, record.exit_code], ['dev', 'fake/fake', 'high', 0])
    assert.deepEqual(record.tools, { shell: 1 })
    assert.deepEqual(record.guardrails, { ok: { allow: 1, block: 0 } })
    // The fake model reports 10 input and 5 output tokens for each request: two for the task and one for the title.
    assert.deepEqual([record.tokens.input, record.tokens.output], [30, 15])
    assert.equal(git('status', '--porcelain'), '')
    assert.deepEqual(readdirSync(temporary).filter((name) => name.startsWith('asm-session')), [])
  })

  test('R2: stats prints the totals for each session type and model', async () => {
    const { agent, run } = createProject()
    assert.match((await agent('stats')).stdout, /No session has a record/)
    await run('one')
    await run('two')
    const { stdout } = await agent('stats')
    const [, row = '', ...more] = stdout.trim().split('\n')
    assert.deepEqual(row.split(/\s+/).slice(0, 4), ['dev', 'fake/fake', '2', '0'])
    assert.equal(more.length, 0)
  })
})

test('sessions that start at the same time in a new home folder do not fail', async () => {
  const { run } = createProject()
  const results = await Promise.all(Array.from({ length: 6 }, (_, index) => run(`first use ${index}`)))
  assert.deepEqual(results.map(({ code }) => code), [0, 0, 0, 0, 0, 0], results.find(({ code }) => code !== 0)?.stderr)
})
