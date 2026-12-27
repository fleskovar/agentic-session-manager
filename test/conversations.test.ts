import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, describe, test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { parse } from 'yaml'
import { ConversationLog } from '../src/infrastructure/opencode/conversation-log.ts'
import { SynopsisWriter, type TextRequest } from '../src/infrastructure/opencode/synopsis-writer.ts'
import { startFakeModel, type FakeModel } from './fake-model.ts'
import { createSessionProject } from './session-project.ts'
import { createFolder } from './support.ts'

// Requirements C1 to C8 of docs/specification.md.

const CLI = join(import.meta.dirname, '../src/entry/cli.ts')
const LPM = join(import.meta.dirname, '../node_modules/.bin/lpm')

describe('the log of the conversations', () => {
  function createLog() {
    const project = createFolder({ 'src/a.ts': '', 'docs/b.md': '' })
    const folder = createFolder({})
    const log = new ConversationLog(folder, project)
    const documents = (id = 'ses_1') => new ConversationLog(folder, project).conversations().find((conversation) => conversation.id === id)?.documents
    return { project, log, documents, conversations: () => new ConversationLog(folder, project).conversations() }
  }

  test('C2: a path in the project is relative, and each document is in a list one time', () => {
    const { project, log, documents } = createLog()
    log.addToolCall('ses_1', { tool: 'read', input: { path: 'src/a.ts' } })
    log.addToolCall('ses_1', { tool: 'read', input: { path: join(project, 'src/a.ts') } })
    log.addToolCall('ses_1', { tool: 'read', input: { path: '/etc/hosts' } })
    log.addToolCall('ses_1', { tool: 'edit', input: { path: './docs/b.md' } })
    log.addToolCall('ses_1', { tool: 'write', input: { path: 'new.ts' } })
    assert.deepEqual(documents(), { read: ['src/a.ts', '/etc/hosts'], changed: ['docs/b.md', 'new.ts'] })
  })

  test('C2: each file of a patch is a changed document', () => {
    const { log, documents } = createLog()
    const patchText = '*** Begin Patch\n*** Add File: one.ts\n+*** Add File: no.ts\n*** Update File: two.ts\n*** Move to: three.ts\n@@\n-a\n+b\n*** Delete File: four.ts\n*** End Patch'
    log.addToolCall('ses_1', { tool: 'patch', input: { patchText } })
    assert.deepEqual(documents()?.changed, ['one.ts', 'two.ts', 'three.ts', 'four.ts'])
  })

  test('C2: a folder and the calls of other tools are not documents', () => {
    const { log, documents } = createLog()
    log.addToolCall('ses_1', { tool: 'read', input: { path: 'src' } })
    log.addToolCall('ses_1', { tool: 'grep', input: { path: 'src/a.ts' } })
    log.addToolCall('ses_1', { tool: 'read', input: undefined })
    assert.deepEqual(documents(), { read: [], changed: [] })
  })

  const ISSUE_CALLS = [
    { name: 'the input of a call of light-plan', call: { tool: 'light-plan_link_issues', input: { id: 'T-1', body: 'After\nT-2' }, result: 'T-9' }, issues: ['T-1', 'T-2'] },
    { name: 'the command of lpm', call: { tool: 'shell', input: { command: 'cd app && npx lpm move T-1 --status done' }, result: { output: 'Moved T-9' } }, issues: ['T-1'] },
    { name: 'an issue that light-plan creates', call: { tool: 'light-plan_create_document', input: { parent: 'T-1' }, result: { content: [{ type: 'text', text: '{\n"created": "T-3"}' }] } }, issues: ['T-1', 'T-3'] },
    { name: 'the issues that lpm creates', call: { tool: 'shell', input: { command: 'lpm split T-1 --into 2' }, result: { output: 'Split\nT-3\nT-4' } }, issues: ['T-1', 'T-3', 'T-4'] },
    { name: 'the issue that lpm selects', call: { tool: 'shell', input: { command: 'lpm task start' }, result: { output: 'Started T-5' } }, issues: ['T-5'] },
    { name: 'nothing from a different command', call: { tool: 'shell', input: { command: 'git show T-1' }, result: { output: 'T-2' } }, issues: [] },
    { name: 'nothing from a list of all issues', call: { tool: 'light-plan_list_documents', input: {}, result: 'T-1 T-2' }, issues: [] },
    { name: 'nothing from a document', call: { tool: 'read', input: { path: 'T-1.md' }, result: 'T-2' }, issues: [] },
  ]
  for (const { name, call, issues } of ISSUE_CALLS) {
    test(`C7: the log gets ${name}`, () => {
      const { log, conversations } = createLog()
      log.addToolCall('ses_1', call)
      assert.deepEqual(conversations()[0]?.issues ?? [], issues)
    })
  }

  test('C1: a new answer replaces the title and the synopsis, and an answer without a synopsis keeps the earlier one', () => {
    const { log, conversations } = createLog()
    log.describe('ses_1', 'First', 'One')
    log.describe('ses_1', 'Second', undefined)
    log.describe('ses_2', 'Other', 'Two')
    assert.deepEqual(conversations().map(({ id, title, synopsis }) => [id, title, synopsis]), [['ses_1', 'Second', 'One'], ['ses_2', 'Other', 'Two']])
  })
})

describe('the writer of the synopsis', () => {
  const SOURCE = { firstRequest: 'FIRST', previousSynopsis: 'EARLIER', lastRequest: 'LAST', lastAnswer: 'ANSWER' }

  test('C6: it sends the texts to its model, and returns one line', async () => {
    const requests: TextRequest[] = []
    const writer = new SynopsisWriter('router/team/small#low', async (request) => (requests.push(request), { text: ' One.\nTwo. ' }))
    assert.equal(await writer.write(SOURCE), 'One. Two.')
    assert.deepEqual(requests[0]?.model, { providerID: 'router', id: 'team/small', variant: 'low' })
    for (const text of Object.values(SOURCE)) assert.ok(requests[0]?.prompt.includes(text), `${text} is absent`)
  })

  test('C6: a long conversation makes a short request', async () => {
    let length = 0
    const writer = new SynopsisWriter('a/b', async ({ prompt }) => (length = prompt.length, { text: 'x' }))
    const long = 'word '.repeat(100_000)
    await writer.write({ firstRequest: long, previousSynopsis: long, lastRequest: long, lastAnswer: long })
    assert.ok(length > 1000 && length < 10_000, `The request has ${length} characters.`)
  })

  test('C6: an error and an empty text give no synopsis', async () => {
    assert.equal(await new SynopsisWriter('a/b', async () => { throw new Error('no model') }).write(SOURCE), undefined)
    assert.equal(await new SynopsisWriter('a/b', async () => ({ text: ' \n' })).write(SOURCE), undefined)
  })
})

describe('the index of the conversations', { concurrency: 4 }, () => {
  let model: FakeModel
  before(async () => { model = await startFakeModel() })
  after(() => model.close())

  function createProject(files: Record<string, string> = {}, settings = '') {
    const base = createSessionProject(model, { settings, files: { 'a.txt': 'text\n', ...files } })
    const read = (name: string) => parse(readFileSync(join(base.project, '.asm/conversations', name), 'utf8')) as unknown
    const entries = () => read('index.yml') as { id?: string; title?: string; synopsis?: string; session_type?: string; started?: string; issues?: string[] }[]
    return { ...base, entries, documents: () => read(`${entries()[0]?.id}.yml`) }
  }

  /** The board has the program T-1. */
  function addBoard({ project, env }: { project: string; env: Record<string, string> }): void {
    Object.assign(env, { LPM_HOME: createFolder({}) })
    const lpm = (...args: string[]) => execFileSync(LPM, args, { cwd: project, env: { ...process.env, ...env }, stdio: 'ignore' })
    lpm('init', '--template', 'scrum', '--prefix', 'T', '--local', '--no-omni', '--no-git')
    lpm('new', 'program', 'Program')
  }

  test('C1, C2, C5: a session adds its conversation, and git sees no change', async () => {
    const { run, entries, documents, git } = createProject()
    git('add', '--all')
    git('commit', '--quiet', '--message', 'start')
    const result = await run('WRITE b.txt')
    assert.equal(result.code, 0, result.stderr)

    const [entry, ...others] = entries()
    assert.deepEqual(others, [])
    assert.match(entry?.id ?? '', /^ses_/)
    assert.match(entry?.started ?? '', /^\d{4}-\d\d-\d\dT/)
    assert.deepEqual([entry?.title, entry?.synopsis, entry?.session_type], ['done', 'Synopsis by fake', 'dev'])
    assert.deepEqual(documents(), { read: [], changed: ['b.txt'] })
    assert.equal(git('status', '--short', '--untracked-files=all'), '?? b.txt\n')
  })

  test('C2: the documents of a sub-agent belong to the main conversation', async () => {
    const { run, entries, documents } = createProject()
    const result = await run('DELEGATE general READ a.txt')
    assert.equal(result.code, 0, result.stderr)
    assert.equal(entries().length, 1)
    assert.deepEqual(documents(), { read: ['a.txt'], changed: [] })
  })

  test('C6: synopsis_model selects a model of a different provider', async () => {
    const { run, entries } = createProject({ '.asm/models.yml': 'cheap: other/cheap\n', '.asm/config.yml': 'synopsis_model: cheap\n' })
    const result = await run('prompt-cheap')
    assert.equal(result.code, 0, result.stderr)
    assert.equal(entries()[0]?.synopsis, 'Synopsis by cheap')
    assert.match(JSON.stringify(model.synopsisRequests), /prompt-cheap/)
  })

  test('C6: a model that refuses the synopsis does not change the result of the session', async () => {
    const { run, entries } = createProject()
    const result = await run('REFUSE-SYNOPSIS')
    assert.equal(result.code, 0, result.stderr)
    assert.deepEqual(Object.keys(entries()[0] ?? {}), ['id', 'title', 'session_type', 'started'])
  })

  test('C1: a session that ends before OpenCode has a title uses the first line of the request', async () => {
    const { run, entries } = createProject()
    const result = await run('SLOW-TITLE\nsecond line')
    assert.equal(result.code, 0, result.stderr)
    assert.deepEqual([entries().length, entries()[0]?.title, entries()[0]?.synopsis], [1, 'SLOW-TITLE', 'Synopsis by fake'])
  })

  test('C1: a session that a person stops has an entry with its title, and no synopsis', async () => {
    const { project, env, entries } = createProject()
    const prompt = 'RUN touch started && sleep 5'
    const session = spawn(process.execPath, [CLI, 'session', 'new', 'dev', '--prompt', prompt], { cwd: project, env: { ...process.env, ...env }, stdio: 'ignore' })
    const ended = once(session, 'exit')
    while (!existsSync(join(project, 'started')) && session.exitCode === null) await sleep(50)
    session.kill('SIGTERM')
    await ended
    assert.deepEqual([entries().length, entries()[0]?.title, entries()[0]?.synopsis], [1, 'done', undefined])
  })

  test('C7: an entry has the issues that the commands of lpm name and create, and no other text', async () => {
    const base = createProject()
    addBoard(base)
    const result = await base.run(`RUN ${LPM} new epic UTF-8 --parent t-1`)
    assert.equal(result.code, 0, result.stderr)
    assert.deepEqual(base.entries()[0]?.issues, ['T-1', 'T-2'])
  })

  test('C7: an entry has the issues that the MCP server light-plan gets and creates', async () => {
    const base = createProject({}, `mcp: [{ name: light-plan, registry: false, transport: stdio, command: ${LPM}, args: [mcp] }]\n`)
    addBoard(base)
    const result = await base.run("EXECUTE return await tools['light-plan'].create_document({ type: 'epic', title: 'Epic', parent: 'T-1' })")
    assert.equal(result.code, 0, result.stderr)
    assert.deepEqual(base.entries()[0]?.issues, ['T-1', 'T-2'])
  })

  test('C7: without a board, an entry has no issues, and the session gives no error', async () => {
    const { run, entries } = createProject()
    const result = await run('RUN echo lpm move T-1')
    assert.equal(result.code, 0, result.stderr)
    assert.doesNotMatch(result.stderr, /Warning/)
    assert.equal('issues' in (entries()[0] ?? {}), false)
  })

  test('C3: a session in a worktree adds its conversation to the index of the main checkout', async () => {
    const { run, entries, documents, git } = createProject()
    git('add', '--all')
    git('commit', '--quiet', '--message', 'start')
    const result = await run('READ a.txt', '--worktree', 'feature')
    assert.equal(result.code, 0, result.stderr)
    assert.equal(entries().length, 1)
    assert.deepEqual(documents(), { read: ['a.txt'], changed: [] })
  })
})
