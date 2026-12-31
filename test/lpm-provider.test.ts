import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { cpSync, existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, describe, test } from 'node:test'
import { parse, stringify } from 'yaml'
import { startFakeModel, type FakeModel } from './fake-model.ts'
import { initBoard, NO_LPM, readComments, readIssue, runLpm } from './lpm-board.ts'
import { createSessionProject } from './session-project.ts'
import { createFolder } from './support.ts'

// Requirements W3 and W8 to W10 of docs/specification.md, on a real light-plan board.

const ROOT = join(import.meta.dirname, '..')

type ProviderResult = { code: number | null; output: any; stderr: string }

/** A board with the agents RS-1 (Junior) and RS-2 (Senior), the person RS-3 (Ana), and two stories for Junior: T-4 and T-5. */
function createBoardTemplate(): string {
  const project = createFolder({})
  const lpm = (...args: string[]) => runLpm(project, ...args)
  initBoard(project)
  for (const name of ['Junior', 'Senior', 'Ana']) lpm('new', 'person', name)
  lpm('new', 'program', 'Program')
  lpm('new', 'epic', 'Epic', '--parent', 'T-1')
  lpm('new', 'feature', 'Feature', '--parent', 'T-2')
  lpm('new', 'user_story', 'First', '--parent', 'T-3', '--status', 'ready', '--assignee', 'RS-1', '--set', 'priority=high')
  lpm('new', 'bug', 'Second', '--parent', 'T-3', '--status', 'ready', '--assignee', 'RS-1', '--set', 'priority=low')

  return join(project, '.lpm')
}

const TEMPLATE = NO_LPM ? '' : createBoardTemplate()

function createBoard(project = createFolder({})) {
  cpSync(TEMPLATE, join(project, '.lpm'), { recursive: true })
  const issue = (id: string) => {
    const { status, assignee, flag, depends_on } = readIssue(project, id)
    return { status, assignee, flag, depends_on }
  }
  const comments = (id: string) => readComments(project, id)
  const call = (operation: string, input: object = {}) => new Promise<ProviderResult>((resolve) => {
    const child = spawn(process.execPath, [join(ROOT, 'src/entry/cli.ts'), 'provider', 'lpm', operation], { cwd: project })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (data) => { stdout += data })
    child.stderr.on('data', (data) => { stderr += data })
    child.once('close', (code) => resolve({ code, stderr, output: stdout ? JSON.parse(stdout) : undefined }))
    child.stdin.end(JSON.stringify({ identity: 'RS-1', options: {}, ...input }))
  })
  return { project, issue, comments, call }
}

const FAILURE = { ticket: 'T-4', message: 'The tests fail.', report: 'I tried two solutions.', branch: 'agent/T-4-attempt-1', action: 'escalate' }

let model: FakeModel
before(async () => { model = await startFakeModel() })
after(() => model.close())

describe('lpm provider', { concurrency: 5, skip: NO_LPM }, () => {
  test('W3: next claims the ticket with the highest priority, and returns null when there is none', async () => {
    const { call, issue } = createBoard()
    const first = await call('next')
    assert.equal(first.output.ticket.id, 'T-4', first.stderr)
    assert.equal(first.output.ticket.title, 'First')
    assert.match(first.output.ticket.prompt, /T-4/)
    assert.equal(first.output.ticket.metadata.type, 'user_story')
    assert.equal(first.output.ticket.metadata.priority, 'high')
    assert.equal(issue('T-4').status, 'in_progress')
    // The first ticket is still in progress, so two workers with one identity do not share a ticket.
    assert.equal((await call('next')).output.ticket.id, 'T-5')
    assert.deepEqual((await call('next')).output, { ticket: null })
  })

  test('W3: two calls at the same time get different tickets', async () => {
    const { call } = createBoard()
    const results = await Promise.all([call('next'), call('next')])
    assert.deepEqual(results.map(({ output }) => output.ticket?.id).sort(), ['T-4', 'T-5'])
  })

  test('W31: with feature_branches, a ticket and the review of its feature get the branch of the feature', async () => {
    const project = createFolder({})
    const { call } = createBoard(project)
    const options = { feature_branches: true }
    const branch = { name: 'feature/T-3', base: 'main' }
    assert.deepEqual((await call('next', { options })).output.ticket.branch, branch)

    for (const id of ['T-4', 'T-5']) runLpm(project, 'move', id, '--status', 'done')
    runLpm(project, 'move', 'T-3', '--assignee', 'RS-1')
    const { output } = await call('next', { options })
    assert.equal(output.ticket.id, 'T-3')
    assert.deepEqual(output.ticket.branch, branch)
  })

  test('W31: a ticket has no branch outside a feature, or without feature_branches', async () => {
    const project = createFolder({})
    const { call } = createBoard(project)
    const first = await call('next')
    assert.equal(first.output.ticket.id, 'T-4')
    assert.equal(first.output.ticket.branch, undefined)

    for (const id of ['T-4', 'T-5', 'T-3']) runLpm(project, 'move', id, '--status', 'done')
    runLpm(project, 'move', 'T-2', '--assignee', 'RS-1')
    const { output } = await call('next', { options: { feature_branches: true } })
    assert.equal(output.ticket.id, 'T-2')
    assert.equal(output.ticket.branch, undefined)
  })

  test('W32: a ticket in the default status waits, also with a higher priority, until a person makes it ready', async () => {
    const project = createFolder({})
    const { call, issue } = createBoard(project)
    runLpm(project, 'move', 'T-4', '--status', 'backlog')
    assert.equal((await call('next')).output.ticket.id, 'T-5')
    assert.deepEqual((await call('next')).output, { ticket: null })
    assert.deepEqual(issue('T-4'), { status: 'backlog', assignee: 'RS-1', flag: null, depends_on: [] })

    runLpm(project, 'move', 'T-4', '--status', 'ready')
    assert.equal((await call('next')).output.ticket.id, 'T-4')
  })

  test('W32: include_unassigned does not take a ticket in the default status', async () => {
    const project = createFolder({})
    const { call } = createBoard(project)
    runLpm(project, 'move', 'T-4', '--status', 'backlog', '--assignee', 'none')
    runLpm(project, 'move', 'T-5', '--assignee', 'none')
    const options = { include_unassigned: true }
    assert.equal((await call('next', { options })).output.ticket.id, 'T-5')
    assert.deepEqual((await call('next', { options })).output, { ticket: null })
  })

  test('W32: a ticket in the default status starts when this is also the ready status', async () => {
    const project = createFolder({})
    const { call } = createBoard(project)
    runLpm(project, 'move', 'T-4', '--status', 'backlog')
    assert.equal((await call('next', { options: { ready_status: 'backlog' } })).output.ticket.id, 'T-4')
  })

  test('complete closes the ticket and writes the report and the commit', async () => {
    const { call, issue, comments } = createBoard()
    await call('next')
    const { code, stderr } = await call('complete', { ticket: 'T-4', report: 'I added a file.', commit: 'abc123' })
    assert.equal(code, 0, stderr)
    assert.equal(issue('T-4').status, 'done')
    assert.deepEqual(comments('T-4'), ['Junior: I added a file.\n\nCommit: abc123'])
  })

  test('C8: the comment of a ticket has the ids of its conversations, when it is complete and when it fails', async () => {
    const { call, comments } = createBoard()
    await call('next')
    await call('fail', { ...FAILURE, action: 'retry', conversations: ['ses_1', 'ses_2'] })
    await call('complete', { ticket: 'T-4', report: 'I added a file.', commit: 'abc123', conversations: ['ses_3'] })
    assert.match(comments('T-4')[0] ?? '', /\n\nConversation: ses_1, ses_2$/)
    assert.equal(comments('T-4')[1], 'Junior: I added a file.\n\nCommit: abc123\n\nConversation: ses_3')
  })

  test('C8: a failure without a session gives a comment without a conversation', async () => {
    const { call, comments } = createBoard()
    await call('next')
    await call('fail', { ...FAILURE, conversations: [] })
    assert.doesNotMatch(comments('T-4')[0] ?? '', /Conversation/)
  })

  test('W8: an escalation to an agent gives the ticket to that agent, who gets it with the history', async () => {
    const { call, issue, comments } = createBoard()
    await call('next')
    await call('fail', { ...FAILURE, escalate: { to: 'RS-2', kind: 'agent', support_ticket: false } })
    assert.deepEqual(issue('T-4'), { status: 'ready', assignee: 'RS-2', flag: null, depends_on: [] })
    assert.match(comments('T-4')[0] ?? '', /The tests fail\.[^]*I tried two solutions\.[^]*agent\/T-4-attempt-1/)

    const { output } = await call('next', { identity: 'RS-2' })
    assert.equal(output.ticket.id, 'T-4')
    assert.match(output.ticket.prompt, /I tried two solutions\./)
  })

  test('W9: an escalation to a person flags the ticket, and no agent gets it', async () => {
    const { call, issue, comments } = createBoard()
    await call('next')
    await call('fail', { ...FAILURE, escalate: { to: 'RS-3', kind: 'person', support_ticket: false } })
    const { assignee, flag } = issue('T-4')
    assert.deepEqual({ assignee, flag }, { assignee: 'RS-3', flag: 'help' })
    assert.equal(comments('T-4').length, 1)
    assert.deepEqual((await call('next', { identity: 'RS-3' })).output, { ticket: null })
  })

  test('a failure without an escalation target flags the ticket and keeps the assignee', async () => {
    const { call, issue } = createBoard()
    await call('next')
    await call('fail', FAILURE)
    const { assignee, flag } = issue('T-4')
    assert.deepEqual({ assignee, flag }, { assignee: 'RS-1', flag: 'help' })
  })

  for (const action of ['retry', 'escalate']) {
    test(`W34: the action "${action}" does not open a closed ticket when all its changes are saved`, async () => {
      const { project, call, issue, comments } = createBoard()
      await call('next')
      runLpm(project, 'move', 'T-4', '--status', 'done')
      const { code, stderr } = await call('fail', { ...FAILURE, action, branch: undefined, escalate: { to: 'RS-2', kind: 'agent', support_ticket: false } })
      assert.equal(code, 0, stderr)
      assert.deepEqual(issue('T-4'), { status: 'done', assignee: 'RS-1', flag: null, depends_on: [] })
      assert.match(comments('T-4')[0] ?? '', /The tests fail\./)
    })
  }

  test('W34: a closed ticket goes back to the queue when its changes are only in a separate branch', async () => {
    const { project, call, issue } = createBoard()
    await call('next')
    runLpm(project, 'move', 'T-4', '--status', 'done')
    await call('fail', { ...FAILURE, action: 'retry' })
    assert.equal(issue('T-4').status, 'ready')
  })

  test('W10: a support ticket goes to the target, and the first ticket waits for it', async () => {
    const { call, issue } = createBoard()
    await call('next')
    const { code, stderr } = await call('fail', { ...FAILURE, escalate: { to: 'RS-2', kind: 'agent', support_ticket: true } })
    assert.equal(code, 0, stderr)
    assert.deepEqual(issue('T-4'), { status: 'ready', assignee: 'RS-1', flag: null, depends_on: ['T-6'] })
    assert.equal((await call('next')).output.ticket.id, 'T-5')

    const support = await call('next', { identity: 'RS-2' })
    assert.equal(support.output.ticket.id, 'T-6')
    assert.match(support.output.ticket.prompt, /T-4 waits for this ticket[^]*The tests fail\./)
    await call('complete', { identity: 'RS-2', ticket: 'T-6', report: 'Solved.' })
    assert.equal((await call('next')).output.ticket.id, 'T-4')
  })

  test('a retry puts the ticket back in the queue of the same agent', async () => {
    const { call, issue } = createBoard()
    await call('next')
    await call('fail', { ...FAILURE, action: 'retry' })
    assert.deepEqual(issue('T-4'), { status: 'ready', assignee: 'RS-1', flag: null, depends_on: [] })
  })

  /** The feature T-3 belongs to Senior, and its two stories are done. */
  async function createReview() {
    const project = createFolder({})
    const board = createBoard(project)
    const lpm = (...args: string[]) => runLpm(project, ...args)
    lpm('move', 'T-3', '--assignee', 'RS-2')
    for (const ticket of ['T-4', 'T-5']) {
      await board.call('next')
      await board.call('complete', { ticket, report: 'Done.' })
    }
    return { ...board, lpm }
  }

  test('a finished feature goes to its assignee as a review, and the end of the review closes it', async () => {
    const { call, issue, comments } = await createReview()
    const { output, stderr } = await call('next', { identity: 'RS-2' })
    assert.equal(output.ticket?.id, 'T-3', stderr)
    assert.match(output.ticket.prompt, /Review brief/)
    assert.equal(output.ticket.metadata.type, 'feature')

    await call('complete', { identity: 'RS-2', ticket: 'T-3', report: 'Approved.' })
    assert.equal(issue('T-3').status, 'done')
    assert.deepEqual(comments('T-3'), ['Senior: Approved.'])
  })

  test('a review goes to no other agent, also when it has no assignee', async () => {
    const { call, lpm } = await createReview()
    assert.deepEqual((await call('next', { options: { include_unassigned: true } })).output, { ticket: null })
    lpm('move', 'T-3', '--assignee', 'none')
    assert.deepEqual((await call('next', { options: { include_unassigned: true } })).output, { ticket: null })
  })

  test('a review with a role as its assignee goes to an agent that covers the role, and to no other agent', async () => {
    const { call, issue, lpm } = await createReview()
    lpm('new', 'role', 'Reviewer')
    lpm('link', 'RS-2', '--covers', 'RS-4')
    lpm('move', 'T-3', '--assignee', 'Reviewer')
    assert.deepEqual((await call('next')).output, { ticket: null })
    assert.equal((await call('next', { identity: 'RS-2' })).output.ticket?.id, 'T-3')
    assert.equal(issue('T-3').assignee, 'RS-2')
  })

  test('a review that adds a correction keeps the feature open, and starts again after the correction', async () => {
    const { call, issue, comments, lpm } = await createReview()
    await call('next', { identity: 'RS-2' })
    lpm('new', 'bug', 'Correction', '--parent', 'T-3', '--status', 'ready', '--assignee', 'RS-1')
    const { code, stderr } = await call('complete', { identity: 'RS-2', ticket: 'T-3', report: 'Changes requested: T-6.' })
    assert.equal(code, 0, stderr)
    assert.deepEqual([issue('T-3').status, issue('T-3').assignee], ['in_progress', 'RS-2'])
    assert.deepEqual(comments('T-3'), ['Senior: Changes requested: T-6.'])
    assert.deepEqual((await call('next', { identity: 'RS-2' })).output, { ticket: null })

    assert.equal((await call('next')).output.ticket.id, 'T-6')
    await call('complete', { ticket: 'T-6', report: 'Corrected.' })
    const again = await call('next', { identity: 'RS-2' })
    assert.equal(again.output.ticket.id, 'T-3')
    assert.match(again.output.ticket.prompt, /Changes requested: T-6\./)
  })

  test('a review stays open when the correction is done before the reviewer finishes', async () => {
    const { call, issue, lpm } = await createReview()
    await call('next', { identity: 'RS-2' })
    lpm('new', 'bug', 'Correction', '--parent', 'T-3', '--status', 'ready', '--assignee', 'RS-1')
    await call('next')
    await call('complete', { ticket: 'T-6', report: 'Corrected.' })
    await call('complete', { identity: 'RS-2', ticket: 'T-3', report: 'Changes requested: T-6.' })
    assert.equal(issue('T-3').status, 'to_review')
  })

  test('a failed review stays a review for the next agent, and after a retry', async () => {
    const { call, issue } = await createReview()
    await call('next', { identity: 'RS-2' })
    await call('fail', { ...FAILURE, identity: 'RS-2', ticket: 'T-3', action: 'retry' })
    assert.equal(issue('T-3').status, 'to_review')

    await call('next', { identity: 'RS-2' })
    await call('fail', { ...FAILURE, identity: 'RS-2', ticket: 'T-3', escalate: { to: 'RS-1', kind: 'agent', support_ticket: false } })
    const { output } = await call('next')
    assert.equal(output.ticket?.id, 'T-3')
    assert.match(output.ticket.prompt, /Review brief/)
  })

  test('"turns" counts how often an agent took the ticket, and starts again after a person clears the flag', async () => {
    const project = createFolder({})
    const { call } = createBoard(project)
    const turns = async (identity: string) => {
      const { ticket } = (await call('next', { identity })).output
      return [ticket.id, ticket.turns]
    }
    assert.deepEqual(await turns('RS-1'), ['T-4', 1])
    await call('fail', { ...FAILURE, escalate: { to: 'RS-2', kind: 'agent', support_ticket: false } })
    assert.deepEqual(await turns('RS-2'), ['T-4', 2])

    await call('fail', { ...FAILURE, identity: 'RS-2' })
    runLpm(project, 'flag', 'clear', 'T-4', '--comment', 'Use the second solution.')
    runLpm(project, 'move', 'T-4', '--status', 'ready')
    assert.deepEqual(await turns('RS-2'), ['T-4', 1])
  })

  test('each round of a review is a turn', async () => {
    const { call, lpm } = await createReview()
    assert.equal((await call('next', { identity: 'RS-2' })).output.ticket.turns, 1)
    lpm('new', 'bug', 'Correction', '--parent', 'T-3', '--status', 'ready', '--assignee', 'RS-1')
    await call('complete', { identity: 'RS-2', ticket: 'T-3', report: 'Changes requested: T-6.' })
    await call('next')
    await call('complete', { ticket: 'T-6', report: 'Corrected.' })
    assert.equal((await call('next', { identity: 'RS-2' })).output.ticket.turns, 2)

    // The commands that docs/features/worker.md gives to the person.
    await call('fail', { ...FAILURE, identity: 'RS-2', ticket: 'T-3' })
    lpm('flag', 'clear', 'T-3', '--comment', 'Accept it without the second change.')
    lpm('move', 'T-3', '--status', 'to_review')
    const { ticket } = (await call('next', { identity: 'RS-2' })).output
    assert.deepEqual([ticket.id, ticket.turns], ['T-3', 1])
  })

  test('a ticket above max_turns gets the flag "help" on the board, and no agent gets it', async () => {
    const { project, git, agent } = createSessionProject(model, {
      files: {
        '.gitignore': '.lpm\n',
        ...worker('junior', 'RS-1', '{ to: RS-2, kind: agent }'),
        ...worker('senior', 'RS-2', '{ to: RS-1, kind: agent }\nmax_turns: 1'),
      },
    })
    const { issue, comments, call } = createBoard(project)
    git('add', '--all')
    git('commit', '--quiet', '--message', 'start')
    await call('next')
    await call('fail', { ...FAILURE, escalate: { to: 'RS-2', kind: 'agent', support_ticket: false } })

    const { code, stderr } = await agent('run', 'senior')
    assert.equal(code, 0, stderr)
    const { assignee, flag } = issue('T-4')
    assert.deepEqual({ assignee, flag }, { assignee: 'RS-2', flag: 'help' })
    assert.match(comments('T-4').at(-1) ?? '', /max_turns/)
    assert.deepEqual((await call('next', { identity: 'RS-2' })).output, { ticket: null })
  })

  test('an unknown identity and an unknown option stop the call with a message', async () => {
    const { call } = createBoard()
    const identity = await call('next', { identity: 'RS-9' })
    assert.equal(identity.code, 1)
    assert.match(identity.stderr, /RS-9/)
    const option = await call('next', { options: { unassigned: true } })
    assert.equal(option.code, 1)
    assert.match(option.stderr, /unassigned/)
  })

  // W22
  test('the lpm commands of an agent have the identity of its worker file', async () => {
    const { project, git, agent } = createSessionProject(model, { files: { '.gitignore': '.lpm\n', ...worker('junior', 'RS-1', '{ to: RS-3, kind: person }') } })
    createBoard(project)
    runLpm(project, 'set', 'T-4', '--body-file', join(createFolder({ 'body.md': 'RUN echo $LPM_USER > user.txt\n' }), 'body.md'))
    git('add', '--all')
    git('commit', '--quiet', '--message', 'start')
    const result = await agent('run', 'junior')
    assert.equal(result.code, 0, result.stderr)
    assert.equal(readFileSync(join(project, 'user.txt'), 'utf8'), 'RS-1\n')
  })

  test('a worker completes one ticket and escalates the other through a senior agent to a person', async () => {
    const { project, git, agent } = createSessionProject(model, {
      settings: 'guardrails: [check]\n',
      files: {
        '.gitignore': '.lpm\n',
        '.asm/guardrails/check/guardrail.yml': 'use: command\nmax_blocks: 0\noptions: { run: "test ! -e bad.txt" }\n',
        ...worker('junior', 'RS-1', '{ to: RS-2, kind: agent }'),
        ...worker('senior', 'RS-2', '{ to: RS-3, kind: person }'),
      },
    })
    const { issue, comments } = createBoard(project)
    // The fake model reads its command from the first "RUN" in the brief.
    for (const [id, command] of [['T-4', 'echo good > good.txt'], ['T-5', 'echo bad > bad.txt']] as const) {
      const body = join(createFolder({ 'body.md': `RUN ${command}\n` }), 'body.md')
      runLpm(project, 'set', id, '--body-file', body)
    }
    writeFileSync(join(project, 'a.txt'), 'original\n')
    git('add', '--all')
    git('commit', '--quiet', '--message', 'start')

    const junior = await agent('run', 'junior')
    assert.equal(junior.code, 0, junior.stderr)
    assert.equal(issue('T-4').status, 'done')
    assert.equal(issue('T-5').assignee, 'RS-2')

    const senior = await agent('run', 'senior')
    assert.equal(senior.code, 0, senior.stderr)
    const { assignee, flag } = issue('T-5')
    assert.deepEqual({ assignee, flag }, { assignee: 'RS-3', flag: 'help' })
    assert.equal(comments('T-5').length, 2)
    assert.equal(git('log', '--format=%s', 'main'), 'T-4: First\nstart\n')
    assert.deepEqual(git('branch', '--format=%(refname:short)').trim().split('\n'), ['agent/T-5-attempt-1', 'agent/T-5-attempt-2', 'main'])
    assert.equal(git('status', '--porcelain'), '')
  })
})

const HAS_CONDITIONS = !NO_LPM && runLpm(ROOT, '--help').includes('conditions')
const needsConditions = { skip: !HAS_CONDITIONS && 'this version of lpm has no conditions' }

/** The prompt of the fake model that makes a shell guardrail pass on the second attempt. */
const asksFor = (file: string) => `test -f ${file} || { printf 'WRI%s ${file}' TE; exit 1; }`

// W23. These tests use the ready-made guardrails.
describe('guardrails that close a ticket', { concurrency: 4, skip: NO_LPM }, () => {
  /** Junior does T-4 and T-5, and T-5 waits for T-4. Senior reviews the feature T-3. */
  function createProject(tests: string, body = 'Do the work.', settings = '') {
    const readyMade = (name: string) => ({ [`.asm/guardrails/${name}/guardrail.yml`]: readFileSync(join(ROOT, `templates/.asm/guardrails/${name}/guardrail.yml`), 'utf8') })
    const worktree = createSessionProject(model, {
      settings: `guardrails: [ticket-done, ticket-actions, ticket-start, { use: command, name: tests, options: { run: ${JSON.stringify(tests)} } }]\n${settings}`,
      files: {
        '.gitignore': '.lpm\n',
        'docs/guide.md': 'text\n',
        ...readyMade('ticket-start'), ...readyMade('ticket-actions'), ...readyMade('ticket-done'), ...readyMade('review-done'),
        ...worker('junior', 'RS-1', '{ to: RS-3, kind: person }'),
        ...worker('senior', 'RS-2', '{ to: RS-3, kind: person }', 'guardrails: { disable: [ticket-start, ticket-done], enable: [review-done] }\n'),
      },
    })
    const { project, git, agent } = worktree
    const board = createBoard(project)
    const lpm = (...args: string[]) => runLpm(project, ...args)
    const setBody = (id: string, text: string) => lpm('set', id, '--body-file', join(createFolder({ 'body.md': `${text}\n` }), 'body.md'))
    setBody('T-4', body)
    lpm('link', 'T-5', '--depends-on', 'T-4')
    lpm('move', 'T-3', '--assignee', 'RS-2')
    git('add', '--all')
    git('commit', '--quiet', '--message', 'start')
    const work = async (name: string) => {
      const result = await agent('run', name)
      assert.equal(result.code, 0, result.stderr)
    }
    return { ...worktree, ...board, lpm, setBody, work }
  }

  test('the ticket closes after the other guardrails pass, and the next ticket starts', async () => {
    const { work, issue, comments, git } = createProject(asksFor('ok.txt'))
    await work('junior')
    assert.deepEqual([issue('T-4').status, issue('T-5').status], ['done', 'done'])
    assert.equal(comments('T-4').length, 1)
    assert.match(git('log', '--format=%s'), /^T-4: First$/m)
  })

  test('the ticket stays open while another guardrail fails', async () => {
    const { work, issue } = createProject('exit 1')
    await work('junior')
    const { status, flag, assignee } = issue('T-4')
    assert.deepEqual({ status, flag, assignee }, { status: 'in_progress', flag: 'help', assignee: 'RS-3' })
    assert.equal(issue('T-5').status, 'ready')
  })

  test('a session of a person does not close the ticket of that person', async () => {
    const { project, issue, run, lpm } = createProject('true')
    lpm('me', 'RS-1')
    lpm('task', 'start', 'T-4')
    const result = await run('hello')
    assert.equal(result.code, 0, result.stderr)
    assert.equal(issue('T-4').status, 'in_progress', project)
  })

  test('an approved review closes the feature', async () => {
    const { work, issue } = createProject('true')
    await work('junior')
    await work('senior')
    assert.equal(issue('T-3').status, 'done')
  })

  test('a feature with a correction ticket stays open, and the reviewer can finish', async () => {
    const { work, issue, setBody } = createProject('true')
    await work('junior')
    setBody('T-3', 'RUN lpm new bug Fix --parent T-3 --assignee RS-1 --status ready')
    await work('senior')
    assert.deepEqual([issue('T-3').status, issue('T-3').flag, issue('T-3').assignee], ['in_progress', null, 'RS-2'])
  })

  // W24
  // lpm fires an action with the mode "auto" at each change of the board, also when a guardrail makes the change.
  for (const mode of ['manual', 'auto']) {
    test(`W24: the agent does the prompt of an action with the mode "${mode}" one time, before the ticket closes`, async () => {
      const { work, issue, lpm, git } = createProject('true')
      lpm('actions', 'add', 'T-4', 'note', '--mode', mode, '--status', 'in_progress', '--prompt', 'WRITE action-note.txt')
      await work('junior')
      assert.equal(issue('T-4').status, 'done')
      assert.match(git('ls-files'), /^action-note\.txt$/m)
      assert.equal(lpm('actions', 'show', 'T-4').match(/note  delivered$/gm)?.length, 1)
    })
  }

  // Nobody would read a prompt that fires in the provider.
  test('the provider fires no action with the mode "auto"', async () => {
    const { call, issue, lpm } = createProject('true')
    lpm('actions', 'add', 'T-4', 'note', '--mode', 'auto', '--status', 'in_progress', '--prompt', 'Write a note.')
    await call('next')
    assert.equal(issue('T-4').status, 'in_progress')
    assert.doesNotMatch(lpm('actions', 'show', 'T-4'), /delivered/)
  })

  test('the agent gets the output of an action whose command fails', async () => {
    const { work, issue, lpm, git } = createProject('true')
    lpm('actions', 'add', 'T-4', 'broken', '--status', 'in_progress', '--run', "printf 'WRI%s correction.txt' TE; exit 3")
    await work('junior')
    assert.equal(issue('T-4').status, 'done')
    assert.match(git('ls-files'), /^correction\.txt$/m)
  })

  test('an action does not fire while another guardrail fails', async () => {
    const { work, issue, lpm } = createProject('exit 1')
    lpm('actions', 'add', 'T-4', 'announce', '--status', 'in_progress', '--prompt', 'Announce the result.')
    await work('junior')
    assert.equal(issue('T-4').flag, 'help')
    assert.doesNotMatch(lpm('actions', 'show', 'T-4'), /delivered/)
  })

  test('the other guardrails check the files that the command of an action changed', async () => {
    const { work, issue, lpm } = createProject('! test -f generated.txt')
    lpm('actions', 'add', 'T-4', 'generate', '--status', 'in_progress', '--run', 'touch generated.txt')
    await work('junior')
    assert.deepEqual([issue('T-4').status, issue('T-4').flag], ['in_progress', 'help'])
  })

  test('an action whose command nobody approved does not run, and the ticket goes to a person', async () => {
    const { project, work, issue, comments, lpm } = createProject('true')
    lpm('actions', 'add', 'T-4', 'deploy', '--status', 'in_progress', '--run', 'touch approved.txt')
    const file = join(project, '.lpm', readdirSync(join(project, '.lpm'), { recursive: true, encoding: 'utf8' }).find((path) => path.endsWith('T-4/_actions.md'))!)
    writeFileSync(file, readFileSync(file, 'utf8').replace('approved.txt', 'changed.txt'))
    await work('junior')
    assert.equal(existsSync(join(project, 'changed.txt')), false)
    assert.deepEqual([issue('T-4').status, issue('T-4').flag], ['in_progress', 'help'])
    assert.match(comments('T-4').join('\n'), /ticket-actions[^]*needs approval/)
  })

  // The agent must not close its own ticket, change its conditions or approve the command of an action.
  for (const [command, isDenied] of [['lpm task done T-4', true], ['lpm conditions rm T-4 note', true], ['lpm actions approve T-4', true], ['lpm conditions check T-4', false]] as const) {
    test(`the permissions of the ready-made type developer ${isDenied ? 'deny' : 'allow'} "${command}"`, async () => {
      const { permissions } = parse(readFileSync(join(ROOT, 'templates/.asm/session_types/developer.session.yml'), 'utf8')) as { permissions: object[] }
      const { work } = createProject('true', `RUN ${command}`, `permissions: ${JSON.stringify(permissions)}\n`)
      await work('junior')
      assert.equal(/denied|not allowed|permission/i.test(model.toolResult(command)), isDenied, model.toolResult(command))
    })
  }

  test('W23: the provider starts a ticket that must increase a number, also when nobody on this computer approved the command', needsConditions, async () => {
    const { project, call, issue, lpm } = createProject('true')
    lpm('conditions', 'add', 'T-4', 'lines', '--run', 'wc -l < docs/guide.md', '--increases-by', '1')
    // This file has the approvals. Git ignores it, so the computer of another person does not have it.
    rmSync(join(project, '.lpm/local.json'))
    const { code, output, stderr } = await call('next')
    assert.equal(code, 0, stderr)
    assert.equal(output.ticket.id, 'T-4')
    assert.equal(issue('T-4').status, 'in_progress')
  })

  // lpm starts the ticket and ends with exit code 1. Without an owner, the ticket would stay in progress.
  test('the provider gives a ticket to the agent when lpm cannot measure its number at the start', needsConditions, async () => {
    const { call, issue, lpm } = createProject('true')
    lpm('conditions', 'add', 'T-4', 'lines', '--run', 'exit 3', '--increases-by', '1')
    const { output, stderr } = await call('next')
    assert.equal(output?.ticket?.id, 'T-4', stderr)
    assert.equal(issue('T-4').status, 'in_progress')
  })

  test('the agent gets the report of a failed condition and corrects the work', needsConditions, async () => {
    const { work, issue, lpm, git } = createProject('true')
    lpm('conditions', 'add', 'T-4', 'note', '--title', 'The note exists', '--run', asksFor('note.txt'))
    await work('junior')
    assert.deepEqual([issue('T-4').status, issue('T-5').status], ['done', 'done'])
    assert.match(git('ls-files'), /^note\.txt$/m)
    assert.match(lpm('check'), /board is valid/)
  })

  test('each command in the skill asm-conditions is correct, and each name in its table is in the board template', needsConditions, () => {
    const { lpm, project } = createProject('true')
    const text = readFileSync(join(ROOT, 'packages/asm/.apm/skills/asm-conditions/SKILL.md'), 'utf8')
    const { conditions } = parse(readFileSync(join(ROOT, 'templates/board/squad.yml'), 'utf8').replaceAll(/\b[A-Z]+_FILES\b/g, '["src/**"]')) as { conditions: Record<string, object> }
    const table = /\| Type \| Named conditions[^]*?\n\n/.exec(text)?.[0] ?? ''
    const names = [...table.matchAll(/^\| [^|]+ \|([^|]+)\|/gm)].flatMap(([, cell = '']) => [...cell.matchAll(/`([\w-]+)`/g)].map(([, name = '']) => name))
    assert.deepEqual([...new Set(names)].sort(), Object.keys(conditions).sort())

    const example = parse(/```yaml\n([^]*?)```/.exec(text)?.[1] ?? '') as { conditions: Record<string, object> }
    writeFileSync(join(project, '.lpm/config.yml'), `${readFileSync(join(project, '.lpm/config.yml'), 'utf8')}\n${stringify({ conditions: { ...conditions, ...example.conditions } })}`)
    const commands = text.match(/^ *lpm conditions add .*$/gm) ?? []
    assert.ok(commands.length > 5)
    for (const command of commands) execFileSync('sh', ['-c', command.replaceAll('APP-7', 'T-4')], { cwd: project, stdio: 'pipe' })
    assert.match(lpm('conditions', 'list', 'T-4'), new RegExp(`${commands.length} conditions`))
  })

  test('a condition that never passes escalates the ticket', needsConditions, async () => {
    const { work, issue, comments, lpm } = createProject('true')
    lpm('conditions', 'add', 'T-4', 'never', '--run', 'false')
    await work('junior')
    assert.deepEqual([issue('T-4').status, issue('T-4').flag, issue('T-5').status], ['in_progress', 'help', 'ready'])
    assert.match(comments('T-4').join('\n'), /ticket-done[^]*FAILED `never`/)
  })

  for (const [command, status] of [['true', 'done'], ['false', 'in_review']] as const) {
    test(`a reviewed feature with the condition "${command}" gets the status ${status}`, needsConditions, async () => {
      const { work, issue, lpm } = createProject('true')
      lpm('conditions', 'add', 'T-3', 'journey', '--run', command)
      await work('junior')
      await work('senior')
      assert.equal(issue('T-3').status, status)
    })
  }

  test('commits of a setup command are not the work of the ticket', needsConditions, async () => {
    const { work, issue, lpm } = createProject('true', 'Do the work.', 'setup: ["echo merged >> docs/guide.md && git commit --quiet --all --message merged"]\n')
    lpm('conditions', 'add', 'T-4', 'guide', '--changed', 'docs/guide.md')
    await work('junior')
    assert.deepEqual([issue('T-4').status, issue('T-4').flag], ['in_progress', 'help'])
  })

  test('a second attempt has a new start, so commits between the attempts do not count', needsConditions, async () => {
    const { project, work, issue, lpm, git } = createProject('true')
    lpm('conditions', 'add', 'T-4', 'guide', '--changed', 'docs/guide.md')
    await work('junior')
    lpm('flag', 'clear', 'T-4', '--comment', 'Try again.')
    lpm('move', 'T-4', '--assignee', 'RS-1', '--status', 'ready')
    writeFileSync(join(project, 'docs/guide.md'), 'a colleague\n')
    git('commit', '--quiet', '--all', '--message', 'colleague')
    await work('junior')
    assert.deepEqual([issue('T-4').status, issue('T-4').flag], ['in_progress', 'help'])
  })
})

function worker(name: string, identity: string, escalate: string, more = ''): Record<string, string> {
  return {
    [`.asm/workers/${name}.yml`]: `session_type: dev
identity: ${identity}
provider: { command: [asm, provider, lpm] }
poll_interval: 1s
idle_timeout: 1s
escalate: ${escalate}
${more}`,
  }
}
