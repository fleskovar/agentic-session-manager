import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { chmodSync, existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, describe, test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { Repository } from '../src/infrastructure/repository.ts'
import { startFakeModel, type FakeModel } from './fake-model.ts'
import { createFolder } from './support.ts'
import { createWorkerProject, type WorkerSetup } from './worker-project.ts'

// Requirements W27 to W30 of docs/specification.md: the tickets of one feature share one branch.

const BRANCH = { name: 'feature/F-1', base: 'main' }

let model: FakeModel
before(async () => { model = await startFakeModel() })
after(() => model.close())

const createWorker = (setup: WorkerSetup) => createWorkerProject(model, setup)

describe('branch of a ticket', { concurrency: 4 }, () => {
  test('W27: the first ticket creates the branch from its base, and the worker then goes back to its own branch', async () => {
    const { start, git, subjects, project } = createWorker({ tickets: [{ id: 'T-1', run: 'echo one > one.txt', branch: BRANCH }] })
    git('switch', '--quiet', '--create', 'home')
    git('commit', '--quiet', '--allow-empty', '--message', 'only on home')
    const { code, stderr } = await start()

    assert.equal(code, 0, stderr)
    assert.deepEqual(subjects('feature/F-1'), ['T-1: Title of T-1', 'start'])
    assert.deepEqual(subjects('main'), ['start'])
    assert.equal(git('branch', '--show-current').trim(), 'home')
    assert.equal(existsSync(join(project, 'one.txt')), false)
  })

  test('W27: the next agent, in a different worktree, continues with the commits of the first agent', async () => {
    const { start, subjects } = createWorker({
      worker: 'max_cost: 0.01\n',
      modelName: 'fake/priced',
      tickets: [{ id: 'T-1', run: 'echo red > test.txt', branch: BRANCH }, { id: 'T-2', run: 'cat test.txt > green.txt', branch: BRANCH }],
    })
    // The cost limit stops each worker after one ticket.
    const first = await start()
    assert.equal(first.code, 0, first.stderr)
    const second = await start('--worktree', 'second')
    assert.equal(second.code, 0, second.stderr)
    assert.deepEqual(subjects('feature/F-1'), ['T-2: Title of T-2', 'T-1: Title of T-1', 'start'])
  })

  test('W28: the agent can make commits, and the branch gets one commit with the identity of the agent as author', async () => {
    const { start, git, subjects } = createWorker({
      tickets: [{ id: 'T-1', run: 'echo a > b.txt; git add .; git commit -m first; echo c > d.txt; git add .; git commit -m second', branch: BRANCH }],
    })
    const { code, stderr } = await start()

    assert.equal(code, 0, stderr)
    assert.deepEqual(subjects('feature/F-1'), ['T-1: Title of T-1', 'start'])
    assert.deepEqual(git('show', '--name-only', '--format=%an', 'feature/F-1').trim().split(/\n+/), ['bot', 'b.txt', 'd.txt'])
  })

  test('W29: the worker keeps its ticket and waits while a different worktree uses the branch', async () => {
    const { project, env, git, calls, subjects } = createWorker({ idle: '20s', tickets: [{ id: 'T-1', run: 'echo one > one.txt', branch: BRANCH }] })
    git('worktree', 'add', '--quiet', '-b', 'feature/F-1', join(env.TMPDIR, 'other'))
    const child = spawn(process.execPath, [join(import.meta.dirname, '../src/entry/cli.ts'), 'run', 'night'], { cwd: project, env: { ...process.env, ...env } })
    let log = ''
    child.stderr.on('data', (data) => { log += data })
    const ended = new Promise((resolve) => child.once('exit', resolve))
    while (!log.includes('waits')) {
      assert.equal(child.exitCode, null, log)
      await sleep(100)
    }
    assert.match(log, /T-1[^]*feature\/F-1/)
    git('-C', join(env.TMPDIR, 'other'), 'switch', '--quiet', '--detach')
    while (calls().length === 0) {
      assert.equal(child.exitCode, null, log)
      await sleep(100)
    }
    child.kill('SIGINT')
    await ended

    assert.deepEqual(calls().map(({ operation, ticket }) => [operation, ticket]), [['complete', 'T-1']])
    assert.deepEqual(subjects('feature/F-1'), ['T-1: Title of T-1', 'start'])
  })

  test('W29: after the idle timeout, the worker returns the ticket and stops', async () => {
    const { start, env, git, calls } = createWorker({ tickets: [{ id: 'T-1', run: 'true', branch: BRANCH }, { id: 'T-2', run: 'true' }] })
    git('worktree', 'add', '--quiet', '-b', 'feature/F-1', join(env.TMPDIR, 'other'))
    const { code } = await start()

    assert.equal(code, 1)
    assert.deepEqual(calls().map(({ operation, ticket, action }) => [operation, ticket, action]), [['fail', 'T-1', 'retry']])
    assert.match(calls()[0]?.message, /feature\/F-1/)
  })

  test('W29: a branch that the other worktree releases during the attempt is not an error', () => {
    const project = createFolder({ 'a.txt': 'a\n' })
    const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], { cwd: project, encoding: 'utf8' })
    git('init', '--quiet', '--initial-branch=main')
    git('add', '--all')
    git('commit', '--quiet', '--message', 'start')
    const other = join(createFolder({}), 'other')
    git('worktree', 'add', '--quiet', '-b', BRANCH.name, other)
    // After git refuses the branch, this program releases it in the other worktree.
    const real = execFileSync('which', ['git'], { encoding: 'utf8' }).trim()
    const tools = createFolder({ git: `#!/bin/sh\n"${real}" "$@" && exit 0\ncode=$?\n[ "$1" = switch ] && "${real}" -C "${other}" switch --quiet --detach\nexit $code\n` })
    chmodSync(join(tools, 'git'), 0o755)

    const { PATH } = process.env
    process.env.PATH = `${tools}:${PATH}`
    try {
      assert.equal(new Repository(project).enter(BRANCH), true)
    } finally {
      process.env.PATH = PATH
    }
    assert.equal(git('branch', '--show-current').trim(), BRANCH.name)
  })

  test('W27: a branch without its base returns the ticket and stops the worker', async () => {
    const { start, calls } = createWorker({ tickets: [{ id: 'T-1', run: 'true', branch: { name: 'feature/F-1', base: 'trunk' } }] })
    const { code } = await start()

    assert.equal(code, 1)
    assert.deepEqual(calls().map(({ operation, action }) => [operation, action]), [['fail', 'retry']])
    assert.match(calls()[0]?.message, /trunk/)
  })

  test('W30: a ticket that fails leaves the branch as it was', async () => {
    const { start, git, subjects, project } = createWorker({
      settings: 'guardrails: [check]\n',
      files: { '.asm/guardrails/check/guardrail.yml': 'use: command\nmax_blocks: 0\noptions: { run: "test ! -e bad.txt" }\n' },
      tickets: [{ id: 'T-1', run: 'echo bad > bad.txt; git add .; git commit -m own', branch: BRANCH }, { id: 'T-2', run: 'echo two > two.txt' }],
    })
    const { code, stderr } = await start()

    assert.equal(code, 0, stderr)
    assert.deepEqual(subjects('feature/F-1'), ['start'])
    assert.equal(git('show', 'agent/T-1-attempt-1:bad.txt'), 'bad\n')
    // A ticket without a branch stays on the branch of the worker.
    assert.deepEqual(subjects('main'), ['T-2: Title of T-2', 'start'])
    assert.equal(readFileSync(join(project, 'two.txt'), 'utf8'), 'two\n')
  })
})
