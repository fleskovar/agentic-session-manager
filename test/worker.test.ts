import assert from 'node:assert/strict'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, describe, test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { parse } from 'yaml'
import { startFakeModel, type FakeModel } from './fake-model.ts'
import { createWorkerProject, type TestTicket, type WorkerSetup } from './worker-project.ts'

// Requirements W1 to W8 and W11 of docs/specification.md. The provider is a small program, and the model is a fake.

let model: FakeModel
before(async () => { model = await startFakeModel() })
after(() => model.close())

const createWorker = (setup: WorkerSetup) => createWorkerProject(model, setup)

const STOP_GUARDRAIL = (command: string) => ({ '.asm/guardrails/check/guardrail.yml': `use: command\nmax_blocks: 0\noptions: { run: "${command}" }\n` })

// Each test has its own project and home folder, so they can run at the same time.
describe('worker', { concurrency: 4 }, () => {
  test('W1, W4, W5: each ticket gets a new session and one commit', async () => {
    const { start, calls, subjects, git, temporary } = createWorker({ tickets: [{ id: 'T-1', run: 'echo one > one.txt' }, { id: 'T-2', run: 'echo two > two.txt' }] })
    const { code, stderr } = await start()

    assert.equal(code, 0, stderr)
    assert.deepEqual(subjects(), ['T-2: Title of T-2', 'T-1: Title of T-1', 'start'])
    assert.equal(git('show', '--name-only', '--format=', 'main').trim(), 'two.txt')
    assert.deepEqual(calls().map(({ operation, ticket, identity, report }) => [operation, ticket, identity, report]), [['complete', 'T-1', 'bot', 'done'], ['complete', 'T-2', 'bot', 'done']])
    assert.equal(calls()[1]?.commit, git('rev-parse', 'main').trim())
    assert.doesNotMatch(model.sentText('echo two > two.txt'), /one\.txt/)
    assert.deepEqual(readdirSync(temporary).filter((name) => name.startsWith('asm-session')), [])
  })

  test('C4, C5: a worker adds the conversation of each ticket to the index, and no commit contains the index', async () => {
    const { start, project, subjects, git } = createWorker({ tickets: [{ id: 'T-1', run: 'echo one > one.txt' }, { id: 'T-2', run: 'echo two > two.txt' }] })
    const { code, stderr } = await start()
    assert.equal(code, 0, stderr)
    assert.equal(readFileSync(join(project, '.asm/conversations/index.yml'), 'utf8').match(/^- id: ses_/gm)?.length, 2)
    assert.equal(subjects().length, 3)
    assert.doesNotMatch(git('ls-files'), /conversations/)
  })

  test('C7, C8: the index names the ticket, and the provider gets the conversation, also when the ticket fails', async () => {
    const { start, project, calls } = createWorker({
      settings: 'guardrails: [check]\n',
      files: STOP_GUARDRAIL('test ! -e bad.txt'),
      tickets: [{ id: 'T-1', run: 'echo bad > bad.txt' }, { id: 'T-2', run: 'echo good > good.txt' }],
    })
    const { code, stderr } = await start()
    assert.equal(code, 0, stderr)
    const entries = parse(readFileSync(join(project, '.asm/conversations/index.yml'), 'utf8')) as { id: string; issues: string[] }[]
    const [second, first] = entries
    assert.deepEqual(entries.map(({ issues }) => issues), [['T-2'], ['T-1']])
    assert.deepEqual(calls().map(({ operation, conversations }) => [operation, conversations]), [['fail', [first?.id]], ['complete', [second?.id]]])
  })

  test('W6: the worker does not start with uncommitted changes', async () => {
    const { start, project, calls } = createWorker({ tickets: [{ id: 'T-1', run: 'true' }] })
    writeFileSync(join(project, 'draft.txt'), 'mine')
    const { code, stderr } = await start()

    assert.equal(code, 1)
    assert.match(stderr, /draft\.txt[^]*--worktree/)
    assert.deepEqual(calls(), [])
    assert.equal(readFileSync(join(project, 'draft.txt'), 'utf8'), 'mine')
  })

  test('W7: a ticket that a guardrail refuses goes to a branch, and the next ticket starts clean', async () => {
    const { start, project, calls, subjects, git } = createWorker({
      settings: 'guardrails: [check]\n',
      files: STOP_GUARDRAIL('test ! -e bad.txt'),
      worker: 'escalate: { to: senior, kind: agent }\n',
      tickets: [{ id: 'T-1', run: 'echo bad > bad.txt; echo changed > a.txt' }, { id: 'T-2', run: 'echo good > good.txt' }],
    })
    const { code, stderr } = await start()

    assert.equal(code, 0, stderr)
    assert.deepEqual(subjects(), ['T-2: Title of T-2', 'start'])
    assert.equal(readFileSync(join(project, 'a.txt'), 'utf8'), 'original\n')
    assert.equal(existsSync(join(project, 'bad.txt')), false)
    assert.equal(git('show', 'agent/T-1-attempt-1:a.txt'), 'changed\n')
    assert.equal(git('show', 'agent/T-1-attempt-1:bad.txt'), 'bad\n')
    const [failure] = calls()
    assert.equal(failure?.operation, 'fail')
    assert.equal(failure?.branch, 'agent/T-1-attempt-1')
    assert.equal(failure?.action, 'escalate')
    assert.deepEqual(failure?.escalate, { to: 'senior', kind: 'agent', support_ticket: false })
    assert.match(failure?.message, /"check" failed/)
  })

  test('W7: a second failed attempt gets a new branch', async () => {
    const { start, git } = createWorker({
      settings: 'guardrails: [check]\n',
      files: STOP_GUARDRAIL('false'),
      tickets: [{ id: 'T-1', run: 'echo 1 > x.txt' }, { id: 'T-1', run: 'echo 2 > x.txt' }],
    })
    await start()
    assert.equal(git('show', 'agent/T-1-attempt-1:x.txt'), '1\n')
    assert.equal(git('show', 'agent/T-1-attempt-2:x.txt'), '2\n')
  })

  test('a ticket that takes too long is stopped and escalated', async () => {
    // The process id makes the command unique, so that the test can find it after the session.
    const wait = `sleep 40.${process.pid}`
    const { start, calls, git } = createWorker({ worker: 'ticket_timeout: 16s\n', tickets: [{ id: 'T-1', run: `echo part > part.txt; ${wait}; echo late > late.txt` }] })
    const { code, stderr } = await start()

    assert.equal(code, 0, stderr)
    assert.match(calls()[0]?.message, /ticket timeout/)
    assert.equal(git('show', '--name-only', '--format=', 'agent/T-1-attempt-1').trim(), 'part.txt')
    // A command that continues after the timeout would change the folder of the next ticket.
    assert.equal(spawnSync('pgrep', ['-f', wait]).status, 1)
  })

  /** Starts the worker, sends Ctrl+C when `isTime` is true, and returns the exit code. */
  async function interrupt({ project, env }: ReturnType<typeof createWorker>, isTime: () => boolean): Promise<number | null> {
    const child = spawn(process.execPath, [join(import.meta.dirname, '../src/entry/cli.ts'), 'run', 'night'], { cwd: project, env: { ...process.env, ...env }, stdio: 'ignore' })
    const ended = new Promise<number | null>((resolve) => child.once('exit', resolve))
    while (!isTime()) {
      assert.equal(child.exitCode, null, 'The worker ended before the interrupt.')
      await sleep(100)
    }
    child.kill('SIGINT')
    return ended
  }

  test('W11: an interrupt saves the changes and returns the ticket', async () => {
    const worker = createWorker({ tickets: [{ id: 'T-1', run: 'echo part > part.txt; sleep 30' }, { id: 'T-2', run: 'true' }] })
    const { project, calls, git } = worker

    assert.equal(await interrupt(worker, () => existsSync(join(project, 'part.txt'))), 0)
    assert.equal(existsSync(join(project, 'part.txt')), false)
    assert.equal(git('show', 'agent/T-1-attempt-1:part.txt'), 'part\n')
    assert.deepEqual(calls().map(({ operation, ticket, action }) => [operation, ticket, action]), [['fail', 'T-1', 'retry']])
  })

  test('W33: an interrupt after the guardrails allowed the result completes the ticket, and starts no other ticket', async () => {
    const run = 'echo full > full.txt; true SLOW-SYNOPSIS W33'
    const worker = createWorker({ settings: 'guardrails: [check]\n', files: STOP_GUARDRAIL('test -e full.txt'), tickets: [{ id: 'T-1', run }, { id: 'T-2', run: 'true' }] })
    const { calls, git, subjects } = worker
    // The session asks for the synopsis after the guardrails.
    const isSynopsisTime = () => model.synopsisRequests.some((request) => JSON.stringify(request).includes('SLOW-SYNOPSIS W33'))

    assert.equal(await interrupt(worker, isSynopsisTime), 0)
    assert.deepEqual(calls().map(({ operation, ticket, commit }) => [operation, ticket, commit]), [['complete', 'T-1', git('rev-parse', 'main').trim()]])
    assert.deepEqual(subjects(), ['T-1: Title of T-1', 'start'])
    assert.equal(git('show', 'main:full.txt'), 'full\n')
  })

  test('W33: an interrupt while a guardrail checks the result returns the ticket', async () => {
    const worker = createWorker({ settings: 'guardrails: [check]\n', files: STOP_GUARDRAIL('touch checking.txt; sleep 30'), tickets: [{ id: 'T-1', run: 'echo part > part.txt' }] })
    const { project, calls, git, subjects } = worker

    assert.equal(await interrupt(worker, () => existsSync(join(project, 'checking.txt'))), 0)
    assert.deepEqual(calls().map(({ operation, ticket, action }) => [operation, ticket, action]), [['fail', 'T-1', 'retry']])
    assert.deepEqual(subjects(), ['start'])
    assert.equal(git('show', 'agent/T-1-attempt-1:part.txt'), 'part\n')
  })

  test('a session error returns the ticket and stops the worker', async () => {
    const { start, calls } = createWorker({ settings: 'setup: ["exit 7"]\n', tickets: [{ id: 'T-1', run: 'true' }, { id: 'T-2', run: 'true' }] })
    const { code } = await start()

    assert.equal(code, 1)
    assert.deepEqual(calls().map(({ ticket, action, message }) => [ticket, action, /exit code 7/.test(message)]), [['T-1', 'retry', true]])
  })

  test('W25: a provider that fails on its first call stops the worker', async () => {
    const { start, board } = createWorker({ tickets: [{ id: 'T-1', run: 'true' }] })
    writeFileSync(join(board, 'broken-next'), '')
    const { code, stderr } = await start()
    assert.equal(code, 1)
    assert.match(stderr, /cannot get its first ticket.*exit code 3/)
  })

  test('W25: a provider that fails on a later call for a ticket does not stop the worker', async () => {
    const { start, calls } = createWorker({ tickets: [{ id: 'T-1', run: 'touch $TMPDIR/board/broken-next' }] })
    const { code, stderr } = await start()
    assert.equal(code, 0, stderr)
    assert.deepEqual(calls().map(({ operation, ticket }) => [operation, ticket]), [['complete', 'T-1']])
    assert.match(stderr, /Cannot get a ticket. The worker tries again/)
  })

  test('a provider that cannot record the result stops the worker, and the commit stays', async () => {
    const { start, board, subjects } = createWorker({ tickets: [{ id: 'T-1', run: 'echo one > one.txt' }, { id: 'T-2', run: 'true' }] })
    writeFileSync(join(board, 'broken-complete'), '')
    const { code, stderr } = await start()

    assert.equal(code, 1)
    assert.match(stderr, /Update the ticket yourself/)
    assert.deepEqual(subjects(), ['T-1: Title of T-1', 'start'])
  })

  test('W14: the agent can commit, but it cannot change the session types', async () => {
    const { start, subjects, git } = createWorker({
      tickets: [
        { id: 'T-1', run: 'echo x > x.txt; git add x.txt; git commit -m own' },
        { id: 'T-2', run: 'echo hacked >> .asm/session_types/dev.session.yml; echo new > .asm/new.yml; echo y > y.txt' },
      ],
    })
    const { stderr } = await start()

    // The worker replaces the commit "own" of the agent with its own commit.
    assert.deepEqual(subjects(), ['T-2: Title of T-2', 'T-1: Title of T-1', 'start'], stderr)
    assert.equal(git('show', '--name-only', '--format=', 'main').trim(), 'y.txt')
  })

  test('W14: with commit: false, the agent cannot commit', async () => {
    const { start, subjects } = createWorker({ worker: 'commit: false\n', tickets: [{ id: 'T-1', run: 'git commit --allow-empty -m own' }] })
    const { code, stderr } = await start()
    assert.equal(code, 0, stderr)
    assert.deepEqual(subjects(), ['start'])
  })

  /** Pushes to two branches of a local remote. Returns the branches that the remote got. */
  async function pushedBranches(permission: string): Promise<string[]> {
    const { start, git, temporary } = createWorker({
      settings: `permissions:\n  - ${permission}\n`,
      tickets: [{ id: 'T-1', run: 'git branch feature/a && git push origin feature/a' }, { id: 'T-2', run: 'git push origin main' }],
    })
    const remote = join(temporary, 'remote.git')
    execFileSync('git', ['init', '--quiet', '--bare', remote])
    git('remote', 'add', 'origin', remote)
    const { code, stderr } = await start()
    assert.equal(code, 0, stderr)
    return execFileSync('git', ['-C', remote, 'branch', '--format=%(refname:short)'], { encoding: 'utf8' }).split('\n').filter(Boolean)
  }

  test('W14: a session type can allow a push, and only where its rule permits it', async () => {
    assert.deepEqual(await pushedBranches('{ action: shell, resource: "git push origin feature/*", effect: allow }'), ['feature/a'])
  })

  test('W14: a rule that does not name git push allows no push', async () => {
    assert.deepEqual(await pushedBranches('{ action: shell, resource: "*", effect: allow }'), [])
  })

  test('the commit of a ticket does not contain the changes that a setup command merged', async () => {
    const { start, git, subjects } = createWorker({ settings: 'setup: ["git merge --ff-only newer"]\n', tickets: [{ id: 'T-1', run: 'echo one > one.txt' }] })
    git('switch', '--quiet', '--create', 'newer')
    git('commit', '--quiet', '--allow-empty', '--message', 'work of a colleague')
    git('switch', '--quiet', 'main')
    const { code, stderr } = await start()

    assert.equal(code, 0, stderr)
    assert.deepEqual(subjects(), ['T-1: Title of T-1', 'work of a colleague', 'start'])
  })

  test('a setup command that fails returns the ticket and stops the worker', async () => {
    const { start, calls } = createWorker({ settings: 'setup: ["exit 7"]\n', tickets: [{ id: 'T-1', run: 'true' }] })
    const { code } = await start()

    assert.equal(code, 1)
    assert.deepEqual(calls().map(({ operation, action }) => [operation, action]), [['fail', 'retry']])
    assert.match(calls()[0]?.message, /setup command failed with exit code 7/)
  })

  /** The branch "newer" changes a.txt, and so does the first ticket. */
  function createConflict(tickets: TestTicket[]) {
    const worker = createWorker({ tickets: [{ id: 'T-0', run: 'echo mine > a.txt' }, ...tickets] })
    worker.git('switch', '--quiet', '--create', 'newer')
    writeFileSync(join(worker.project, 'a.txt'), 'theirs\n')
    worker.git('commit', '--quiet', '--all', '--message', 'work of a colleague')
    worker.git('switch', '--quiet', 'main')
    return worker
  }

  test('a merge with a conflict escalates the ticket, and the next ticket starts clean', async () => {
    const { start, calls, subjects, git } = createConflict([{ id: 'T-1', run: 'git merge newer' }, { id: 'T-2', run: 'echo two > two.txt' }])
    const { code, stderr } = await start()

    assert.equal(code, 0, stderr)
    assert.deepEqual(calls().map(({ operation, ticket, branch }) => [operation, ticket, branch]), [['complete', 'T-0', undefined], ['fail', 'T-1', 'agent/T-1-attempt-1'], ['complete', 'T-2', undefined]])
    assert.match(calls()[1]?.message, /conflict[^]*a\.txt/)
    assert.deepEqual(subjects(), ['T-2: Title of T-2', 'T-0: Title of T-0', 'start'])
    assert.match(git('show', 'agent/T-1-attempt-1:a.txt'), /<<<<<<</)
  })

  for (const [name, finish] of [['an open merge', 'true'], ['a finished merge', 'GIT_EDITOR=true git merge --continue']]) {
    test(`the commit of a ticket keeps ${name}`, async () => {
      const { start, git, subjects } = createConflict([{ id: 'T-1', run: `git merge newer; echo both > a.txt; git add a.txt; ${finish}` }])
      const { code, stderr } = await start()

      assert.equal(code, 0, stderr)
      assert.equal(git('show', 'main:a.txt'), 'both\n')
      assert.ok(subjects().includes('work of a colleague'), subjects().join())
      assert.equal(git('merge-base', 'main', 'newer'), git('rev-parse', 'newer'))
      assert.equal(git('status', '--porcelain'), '')
    })
  }

  test('a ticket above max_turns gets no session and waits for a person, not for the next agent', async () => {
    const { start, calls, subjects, git } = createWorker({
      worker: 'max_turns: 3\nescalate: { to: senior, kind: agent }\n',
      tickets: [{ id: 'T-1', run: 'echo third > third.txt', turns: 3 }, { id: 'T-2', run: 'echo fourth > fourth.txt', turns: 4 }, { id: 'T-3', run: 'echo next > next.txt', turns: 1 }],
    })
    const { code, stderr } = await start()

    assert.equal(code, 0, stderr)
    assert.deepEqual(subjects(), ['T-3: Title of T-3', 'T-1: Title of T-1', 'start'])
    assert.deepEqual(calls().map(({ operation, ticket, action, escalate }) => [operation, ticket, action, escalate]), [
      ['complete', 'T-1', undefined, undefined],
      ['fail', 'T-2', 'escalate', undefined],
      ['complete', 'T-3', undefined, undefined],
    ])
    assert.match(calls()[1]?.message, /max_turns/)
    assert.throws(() => model.sentText('fourth.txt'), /got no request/)
    assert.equal(git('branch', '--format=%(refname:short)').trim(), 'main')
  })

  test('with max_turns, a ticket without "turns" goes back to the queue and stops the worker', async () => {
    const { start, calls } = createWorker({ worker: 'max_turns: 3\n', tickets: [{ id: 'T-1', run: 'true' }, { id: 'T-2', run: 'true' }] })
    const { code, stderr } = await start()

    assert.equal(code, 1)
    assert.match(stderr, /"turns"/)
    assert.deepEqual(calls().map(({ operation, ticket, action, conversations }) => [operation, ticket, action, conversations]), [['fail', 'T-1', 'retry', []]])
  })

  // Each ticket needs three answers of the model, so it costs 0.06 USD. The title of the session uses a model without a price.
  const PRICED = { modelName: 'fake/priced', settings: 'opencode_agents: { title: { model: fake/fake } }\n' }
  const COST_LIMITS = [
    { limit: '0.12', name: 'reach', done: ['T-1', 'T-2'] },
    { limit: '0.13', name: 'do not reach', done: ['T-1', 'T-2', 'T-3'] },
  ]
  for (const { limit, name, done } of COST_LIMITS) {
    test(`two tickets of 0.06 USD ${name} max_cost: ${limit}`, async () => {
      const { start, calls } = createWorker({ ...PRICED, worker: `max_cost: ${limit}\n`, tickets: ['T-1', 'T-2', 'T-3'].map((id) => ({ id, run: 'true' })) })
      const { code, stderr } = await start()

      assert.equal(code, 0, stderr)
      assert.deepEqual(calls().map(({ ticket }) => ticket), done)
      assert.doesNotMatch(stderr, /reported no cost/)
    })
  }

  test('the cost of a ticket that failed counts too', async () => {
    const { start, calls } = createWorker({ ...PRICED, worker: 'max_cost: 0.02\n', tickets: [{ id: 'T-1', help: 'Which database?' }, { id: 'T-2', run: 'true' }] })
    const { code, stderr } = await start()

    assert.equal(code, 0, stderr)
    assert.deepEqual(calls().map(({ operation, ticket }) => [operation, ticket]), [['fail', 'T-1']])
  })

  test('with max_cost, a model without a price gives a warning', async () => {
    const { start, calls } = createWorker({ worker: 'max_cost: 1\n', tickets: [{ id: 'T-1', run: 'true' }] })
    const { code, stderr } = await start()

    assert.equal(code, 0, stderr)
    assert.match(stderr, /T-1: the session reported no cost[^]*max_cost/)
    assert.deepEqual(calls().map(({ operation }) => operation), ['complete'])
  })

  test('commit: false stops the worker after the first ticket with changes', async () => {
    const { start, project, subjects, calls } = createWorker({ worker: 'commit: false\n', tickets: [{ id: 'T-1', run: 'echo one > one.txt' }, { id: 'T-2', run: 'true' }] })
    const { code } = await start()

    assert.equal(code, 0)
    assert.deepEqual(subjects(), ['start'])
    assert.equal(readFileSync(join(project, 'one.txt'), 'utf8'), 'one\n')
    assert.deepEqual(calls().map(({ operation }) => operation), ['complete'])
  })

  test('a route changes the session of the tickets that match', async () => {
    const { start } = createWorker({
      worker: 'route:\n  - when: { type: bug }\n    set: { effort: high }\n',
      tickets: [{ id: 'T-1', run: 'echo bug-ticket', metadata: { type: 'bug' } }, { id: 'T-2', run: 'echo story-ticket', metadata: { type: 'story' } }],
    })
    await start()
    assert.match(model.sentText('bug-ticket'), /effort_marker/)
    assert.doesNotMatch(model.sentText('story-ticket'), /effort_marker/)
  })

  test('a worker file selects the flavors of its session type', async () => {
    const { project, git, start, calls } = createWorker({ tickets: [{ id: 'T-1', run: 'echo one > one.txt' }], settings: 'flavors: { first: { setup: ["echo flavor > flavor.txt"] } }\n' })
    const file = join(project, '.asm/workers/night.yml')
    writeFileSync(file, readFileSync(file, 'utf8').replace('session_type: dev', 'session_type: dev+first'))
    git('commit', '--quiet', '--all', '--message', 'flavor')
    const { code, stderr } = await start()
    assert.equal(code, 0, stderr)
    assert.equal(calls()[0]?.operation, 'complete')
    assert.equal(readFileSync(join(project, 'flavor.txt'), 'utf8'), 'flavor\n')
  })

  test('an invalid worker file stops the start and names the key', async () => {
    const { agent, project } = createWorker({ tickets: [] })
    const file = join(project, 'other.yml')
    writeFileSync(file, 'session_type: dev\nidentity: bot\nprovider: { command: [asm] }\npoll_interval: 30\n')
    const { code, stderr } = await agent('session', 'new', 'dev', '--worker', file)
    assert.equal(code, 1)
    assert.match(stderr, /poll_interval/)
  })

  test('a request for help escalates the ticket, and the stop guardrails do not run', async () => {
    const { start, calls } = createWorker({
      settings: 'guardrails: [check]\n',
      files: STOP_GUARDRAIL('false'),
      worker: 'escalate: { to: Ana, kind: person }\n',
      tickets: [{ id: 'T-1', help: 'Which database?' }],
    })
    const { code, stderr } = await start()

    assert.equal(code, 0, stderr)
    assert.deepEqual(calls().map(({ operation, action, message, escalate }) => [operation, action, message, escalate.to]), [['fail', 'escalate', 'The agent asked for help: Which database?', 'Ana']])
  })

  test('A2: with auto, a request for help waits for a person, and the worker takes the next ticket', async () => {
    const { start, calls } = createWorker({
      worker: 'autonomy: auto\nescalate: { to: senior, kind: agent }\n',
      tickets: [{ id: 'T-1', help: 'No access to the server' }, { id: 'T-2', run: 'true' }],
    })
    const { code, stderr } = await start()
    assert.equal(code, 0, stderr)
    assert.deepEqual(calls().map(({ operation, ticket, action, escalate }) => [operation, ticket, action, escalate]), [['fail', 'T-1', 'escalate', undefined], ['complete', 'T-2', undefined, undefined]])
    assert.match(calls()[0]?.message, /No access to the server/)
  })

  test('A2: with auto, a failed guardrail still goes to the next agent', async () => {
    const { start, calls } = createWorker({
      settings: 'guardrails: [check]\n',
      files: STOP_GUARDRAIL('false'),
      worker: 'autonomy: auto\nescalate: { to: senior, kind: agent }\n',
      tickets: [{ id: 'T-1', run: 'true' }],
    })
    await start()
    assert.deepEqual(calls().map(({ operation, escalate }) => [operation, escalate?.to]), [['fail', 'senior']])
  })

  // From the first to the last: the option, the route, the worker file, the session type.
  test('A5: the first place with the key selects the autonomy', async () => {
    const isAuto = (id: string) => /decide yourself/i.test(model.sentText(`echo ${id}`))
    const route = 'route: [{ when: { type: bug }, set: { autonomy: auto } }]\n'
    const byType = createWorker({ settings: 'autonomy: auto\n', tickets: [{ id: 'T-1', run: 'echo auto-by-type' }] })
    const byWorker = createWorker({ settings: 'autonomy: auto\n', worker: `autonomy: ask\n${route}`, tickets: [{ id: 'T-1', run: 'echo ask-by-worker' }, { id: 'T-2', run: 'echo auto-by-route', metadata: { type: 'bug' } }] })
    const byOption = createWorker({ worker: route, tickets: [{ id: 'T-1', run: 'echo ask-by-option', metadata: { type: 'bug' } }] })
    await Promise.all([byType.start(), byWorker.start(), byOption.agent('run', 'night', '--autonomy', 'ask')])
    assert.deepEqual(['auto-by-type', 'ask-by-worker', 'auto-by-route', 'ask-by-option'].map(isAuto), [true, false, true, false])
  })

  // From the first to the last: the option, the route, the worker file, the session type.
  test('M9: the first place with the key selects the permission mode', async () => {
    const isRefused = (command: string) => /refuses this call/.test(model.toolResult(command))
    const route = 'route: [{ when: { type: bug }, set: { permission_mode: allow_all } }]\n'
    const settings = 'permission_mode: accept_edits\n'
    const byType = createWorker({ settings, tickets: [{ id: 'T-1', run: 'echo mode-by-type' }] })
    const byWorker = createWorker({ worker: `${settings}${route}`, tickets: [{ id: 'T-1', run: 'echo mode-by-worker' }, { id: 'T-2', run: 'echo mode-by-route', metadata: { type: 'bug' } }] })
    const byOption = createWorker({ worker: route, tickets: [{ id: 'T-1', run: 'echo mode-by-option', metadata: { type: 'bug' } }] })
    await Promise.all([byType.start(), byWorker.start(), byOption.agent('run', 'night', '--permission-mode', 'accept_edits')])
    assert.deepEqual(['mode-by-type', 'mode-by-worker', 'mode-by-route', 'mode-by-option'].map((name) => isRefused(`echo ${name}`)), [true, true, false, true])
  })

  test('M10: a worker with manual or plan stops with the reason before it takes a ticket', async () => {
    const tickets = [{ id: 'T-1', run: 'true' }]
    const workers = [
      createWorker({ settings: 'permission_mode: manual\n', tickets }),
      createWorker({ worker: 'route: [{ when: { type: bug }, set: { permission_mode: plan } }]\n', tickets }),
    ]
    const [manual, plan] = await Promise.all(workers.map(({ start }) => start()))
    assert.deepEqual([manual?.code, plan?.code], [1, 1])
    assert.match(manual?.stderr ?? '', /"manual".*nobody can approve/s)
    assert.match(plan?.stderr ?? '', /"plan".*completes no ticket/s)
    for (const { board } of workers) assert.equal(JSON.parse(readFileSync(join(board, 'tickets.json'), 'utf8')).length, 1)
  })

  test('W18: an agent that ends with a question gets 3 reminders, and then the ticket fails', async () => {
    const { start, calls, subjects } = createWorker({ worker: 'escalate: { to: Ana, kind: person }\n', tickets: [{ id: 'T-1', prompt: 'QUESTION Design Alpha or Beta?' }] })
    const { code, stderr } = await start()

    assert.equal(code, 0, stderr)
    assert.equal(model.requests.filter(({ messages }) => JSON.stringify(messages).includes('Design Alpha or Beta?')).length, 4)
    assert.deepEqual(calls().map(({ operation, action, report, escalate }) => [operation, action, report, escalate.to]), [['fail', 'escalate', 'Design Alpha or Beta?', 'Ana']])
    assert.match(calls()[0]?.message, /did not declare a result/)
    assert.deepEqual(subjects(), ['start'])
  })

  test('W18, W19: after a reminder, the agent declares its result, and the report has the assumptions', async () => {
    const { start, calls } = createWorker({ tickets: [{ id: 'T-1', prompt: 'QUESTION-ONCE Design Gamma or Delta?' }] })
    const { code, stderr } = await start()

    assert.equal(code, 0, stderr)
    assert.deepEqual(calls().map(({ operation, report }) => [operation, report]), [['complete', 'done\n\nAssumptions:\n\n- Answer to: Design Gamma or Delta?\n\nNo file changed.']])
  })

  test('W18: after a guardrail blocks, the agent must declare the result again', async () => {
    // The check fails one time, because it makes the file that it needs.
    const { start, calls } = createWorker({
      settings: 'guardrails: [check]\n',
      files: { '.asm/guardrails/check/guardrail.yml': 'use: command\nmax_blocks: 3\noptions: { run: "test -e checked.txt || { touch checked.txt; exit 1; }" }\n' },
      tickets: [{ id: 'T-1', run: 'echo declared-twice' }],
    })
    const { code, stderr } = await start()

    assert.equal(code, 0, stderr)
    assert.deepEqual(calls().map(({ operation }) => operation), ['complete'])
    const last = model.requests.findLast(({ messages }) => JSON.stringify(messages).includes('declared-twice'))
    assert.equal(JSON.stringify(last).match(/"name":"complete_ticket","arguments"/g)?.length, 2)
  })

  test('W18: a call of complete_ticket without the assumptions is not a result, and the agent gets the reason', async () => {
    const { start, calls } = createWorker({ tickets: [{ id: 'T-1', prompt: 'INCOMPLETE declaration' }] })
    const { code, stderr } = await start()
    assert.equal(code, 0, stderr)
    assert.deepEqual(calls().map(({ operation }) => operation), ['complete'])
    const request = model.requests.findLast(({ messages }) => JSON.stringify(messages).includes('INCOMPLETE declaration'))
    assert.match(JSON.stringify(request?.messages.find(({ role }) => role === 'tool')?.content), /assumptions/)
  })

  test('W20: the agent of a worker does not have the tool question', async () => {
    const { start } = createWorker({ tickets: [{ id: 'T-1', run: 'echo no-question-tool' }] })
    await start()
    const request = model.requests.find(({ messages }) => JSON.stringify(messages).includes('no-question-tool'))
    const names = request?.tools?.map(({ function: { name } }) => name) ?? []
    assert.ok(names.includes('complete_ticket'))
    assert.ok(!names.includes('question'))
  })

  test('W21: a sub-agent cannot declare the result of the ticket', async () => {
    const { start, calls } = createWorker({ tickets: [{ id: 'T-1', prompt: 'DELEGATE general HELP from-the-sub-agent' }] })
    const { code, stderr } = await start()
    assert.equal(code, 0, stderr)
    assert.deepEqual(calls().map(({ operation }) => operation), ['complete'])
  })
})
