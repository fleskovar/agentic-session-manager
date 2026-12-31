import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { parse } from 'yaml'
import { Templates } from '../src/infrastructure/templates.ts'
import { NO_LPM, readIssue, runLpm } from './lpm-board.ts'
import { createFolder } from './support.ts'

// Requirements B1 to B3 of docs/specification.md, on a real board.

const VALUES = { TEST_COMMAND: 'test ! -e tests/red', SOURCE_FILES: '["src/**"]', TEST_FILES: '["tests/**"]', DEMO_FILES: '["demos/**"]' }
const TICKET_TYPES = ['review', 'design', 'scaffold', 'test', 'implementation', 'refactor', 'bug', 'demo', 'documentation', 'research']

type BoardConfig = { hierarchy: (string | string[])[]; issue_types: Record<string, { body: string }>; conditions: Record<string, { run?: string }> }

/** A git project with a board from the template, the person RS-1, the epic T-1 and the feature T-2. */
function createBoard() {
  const project = createFolder({ 'src/a.txt': 'a\n', 'tests/a.txt': 'a\n' })
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd: project, encoding: 'utf8' })
  git('init', '--quiet', '--initial-branch=main')
  git('add', '--all')
  git('commit', '--quiet', '--message', 'start')
  const file = join(createFolder({ 'squad.yml': new Templates().boardTemplate(VALUES) }), 'squad.yml')
  const lpm = (...args: string[]) => runLpm(project, ...args)
  lpm('init', '--template', file, '--prefix', 'T', '--local', '--no-git')
  lpm('new', 'person', 'Ana')
  lpm('me', 'RS-1')
  lpm('new', 'epic', 'Epic')
  lpm('new', 'feature', 'Feature', '--parent', 'T-1')
  /** Creates and starts the ticket T-3 with these named conditions. */
  const startTicket = (type: string, ...conditions: string[]) => {
    lpm('new', type, 'Ticket', '--parent', 'T-2', '--assignee', 'RS-1')
    for (const name of conditions) lpm('conditions', 'add', 'T-3', name, '--use', name)
    lpm('conditions', 'approve', 'T-3')
    lpm('task', 'start', 'T-3')
  }
  /** Returns the output of the attempt to close T-3. */
  const close = (env: Record<string, string> = {}) => {
    const { stdout, stderr } = spawnSync('lpm', ['task', 'done', 'T-3'], { cwd: project, encoding: 'utf8', env: { ...process.env, ...env } })
    return stdout + stderr
  }
  return { project, git, lpm, startTicket, close, status: () => readIssue(project, 'T-3').status, write: (path: string) => writeFileSync(join(project, path), 'new\n') }
}

describe('board template for squads', { concurrency: 5, skip: NO_LPM }, () => {
  test('B1: the template makes a valid board with three levels and ten types of ticket', () => {
    const { lpm, project } = createBoard()
    assert.match(lpm('check'), /valid/)
    const { hierarchy, issue_types, conditions } = parse(new Templates().boardTemplate(VALUES)) as BoardConfig
    assert.deepEqual(hierarchy, ['epic', 'feature', TICKET_TYPES])
    for (const type of TICKET_TYPES) {
      assert.match(issue_types[type]?.body ?? '', /^## /, type)
      lpm('new', type, `A ${type}`, '--parent', 'T-2')
    }
    assert.doesNotMatch(JSON.stringify(conditions), /TEST_COMMAND|_FILES/)
    assert.equal(readIssue(project, 'T-2').status, 'backlog')
  })

  test('B2: a test ticket closes only while its new test fails', () => {
    const { startTicket, close, status, write } = createBoard()
    startTicket('test', 'tests-changed', 'source-unchanged', 'tests-fail')
    write('tests/a.txt')
    assert.match(close(), /must fail before the implementation/)
    assert.equal(status(), 'in_progress')
    write('tests/red')
    close()
    assert.equal(status(), 'done')
  })

  test('B2: a test command that the shell does not find is not a failing test', () => {
    const { project, startTicket, close, status } = createBoard()
    const config = join(project, '.lpm/config.yml')
    execFileSync('sed', ['-i.bak', 's/test ! -e tests\\/red/no-such-command/', config])
    startTicket('test', 'tests-fail')
    assert.match(close(), /did not run \(exit code 127\)/)
    assert.equal(status(), 'in_progress')
  })

  test('B2: an implementation ticket that changes a test does not close', () => {
    const { git, project, startTicket, close, status, write } = createBoard()
    write('tests/red')
    git('add', 'tests')
    git('commit', '--quiet', '--message', 'red')
    startTicket('implementation', 'source-changed', 'tests-unchanged', 'tests-pass')
    write('src/a.txt')
    rmSync(join(project, 'tests/red'))
    assert.match(close(), /FAILED `tests-unchanged`/)
    assert.equal(status(), 'in_progress')
  })

  test('B2: without cdec or pmt, the condition fails and names the program', () => {
    const { startTicket, close, status } = createBoard()
    startTicket('refactor', 'architecture', 'product')
    // The folders of lpm, node and the shell, without the tools of Python.
    const folders = [process.execPath, execFileSync('which', ['lpm'], { encoding: 'utf8' }).trim()].map((path) => join(path, '..'))
    const output = close({ PATH: [...folders, '/usr/bin', '/bin'].join(':') })
    assert.match(output, /cdec is absent\. To install it: pip install code-constraints/)
    assert.match(output, /pmt is absent/)
    assert.equal(status(), 'in_progress')
  })

  test('B3: an agent of a worker cannot close a ticket with the condition "human", and a person can', () => {
    const { startTicket, close, status } = createBoard()
    startTicket('review', 'human')
    assert.match(close({ ASM_TICKET: 'T-9' }), /Only a person can close this ticket/)
    assert.equal(status(), 'in_progress')
    close()
    assert.equal(status(), 'done')
  })
})
