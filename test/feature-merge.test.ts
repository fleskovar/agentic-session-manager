import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { cpSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { parse } from 'yaml'
import { initBoard, NO_LPM, readIssue, runLpm } from './lpm-board.ts'
import { createFolder } from './support.ts'

// Requirements B4 to B7 of docs/specification.md: the ready-made guardrails that merge a feature. No test has a remote.

const TEMPLATES = join(import.meta.dirname, '../templates/.asm/guardrails')

type CommandGuardrail = { options: { run: string } }
type GuardrailResult = { code: number | null; output: string }

/** The board has the person RS-1 (Ana), the agents RS-2 (reviewer) and RS-3 (developer), and the feature T-3 with the story T-4. */
function createBoardTemplate(): string {
  const project = createFolder({})
  const lpm = (...args: string[]) => runLpm(project, ...args)
  initBoard(project)
  for (const name of ['Ana', 'Reviewer', 'Developer']) lpm('new', 'person', name)
  lpm('me', 'RS-1')
  lpm('new', 'program', 'Program')
  lpm('new', 'epic', 'Epic', '--parent', 'T-1')
  lpm('new', 'feature', 'Feature', '--parent', 'T-2', '--assignee', 'RS-2')
  lpm('new', 'user_story', 'Story', '--parent', 'T-3', '--assignee', 'RS-3')
  return join(project, '.lpm')
}

const TEMPLATE = NO_LPM ? '' : createBoardTemplate()

/** The developer finished T-4 on the branch feature/T-3, and the reviewer has this branch in a second worktree. */
function createReview(work: Record<string, string> = { 'a.txt': 'feature\n' }) {
  const project = createFolder({ '.gitignore': '.lpm\n', 'a.txt': 'original\n', 'b.txt': 'original\n', '.asm/config.yml': 'original\n' })
  cpSync(TEMPLATE, join(project, '.lpm'), { recursive: true })
  const review = join(createFolder({}), 'review')
  const gitIn = (folder: string, author: string) => (...args: string[]) =>
    execFileSync('git', args, { cwd: folder, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, GIT_AUTHOR_NAME: author } }).trim()
  const git = gitIn(project, 'Person')
  git('init', '--quiet', '--initial-branch=main')
  git('config', 'user.name', 'Person')
  git('config', 'user.email', 'person@example.com')
  git('add', '--all')
  git('commit', '--quiet', '--message', 'start')
  git('worktree', 'add', '--quiet', '-b', 'feature/T-3', review)
  /** Commits these files to the branch of the feature. */
  const commit = (author: string, files: Record<string, string>) => {
    for (const [path, content] of Object.entries(files)) writeFileSync(join(review, path), content)
    gitIn(review, author)('commit', '--quiet', '--all', '--message', `work of ${author}`)
  }
  commit('RS-3', work)
  const lpm = (...args: string[]) => runLpm(project, ...args)
  const startReview = () => execFileSync('lpm', ['task', 'start', 'T-3'], { cwd: project, env: { ...process.env, LPM_USER: 'RS-2' }, stdio: 'pipe' })
  lpm('move', 'T-4', '--status', 'done')
  startReview()
  const guardrail = (name: string): GuardrailResult => {
    const { options: { run } } = parse(readFileSync(join(TEMPLATES, name, 'guardrail.yml'), 'utf8')) as CommandGuardrail
    const env = { ...process.env, ASM_TICKET: 'T-3', LPM_USER: 'RS-2', LPM_BOARD_PATH: join(project, '.lpm'), GIT_AUTHOR_NAME: 'RS-2' }
    const { status, stdout, stderr } = spawnSync('sh', ['-c', run], { cwd: review, env, encoding: 'utf8' })
    return { code: status, output: stdout + stderr }
  }
  return { project, review, git, commit, lpm, startReview, guardrail, inMain: (path: string) => git('show', `main:${path}`), status: () => readIssue(project, 'T-3').status }
}

describe('merge of a feature', { concurrency: 5, skip: NO_LPM }, () => {
  test('B4: an approved feature goes into the local main in the main checkout, and the feature closes', () => {
    const { guardrail, inMain, status, project } = createReview()
    const { code, output } = guardrail('review-done')
    assert.equal(code, 0, output)
    assert.equal(inMain('a.txt'), 'feature')
    assert.equal(readFileSync(join(project, 'a.txt'), 'utf8'), 'feature\n')
    assert.equal(status(), 'done')
  })

  test('B4: a condition of the feature that fails stops the merge', () => {
    const { guardrail, inMain, status, lpm } = createReview()
    lpm('conditions', 'add', 'T-3', 'complete', '--run', 'grep -q complete a.txt')
    const { code, output } = guardrail('review-done')
    assert.equal(code, 1)
    assert.match(output, /`complete`[^]*correction ticket in T-3/)
    assert.equal(inMain('a.txt'), 'original')
    assert.equal(status(), 'in_review')
  })

  test('B4: the conditions of the feature check the branch, and not the main checkout', () => {
    const { guardrail, status, lpm } = createReview()
    lpm('conditions', 'add', 'T-3', 'complete', '--run', 'grep -q feature a.txt')
    const { code, output } = guardrail('review-done')
    assert.equal(code, 0, output)
    assert.equal(status(), 'done')
  })

  test('B5: a correction ticket keeps the feature open, and nothing goes into main', () => {
    const { guardrail, inMain, status, lpm } = createReview()
    lpm('new', 'bug', 'Correct it', '--parent', 'T-3')
    assert.equal(guardrail('review-done').code, 0)
    assert.equal(inMain('a.txt'), 'original')
    assert.notEqual(status(), 'done')
  })

  test('B5: a conflict does not change main, and the reviewer gets the instruction', () => {
    const { guardrail, inMain, status, git, project } = createReview()
    writeFileSync(join(project, 'a.txt'), 'other feature\n')
    git('commit', '--quiet', '--all', '--message', 'other feature')
    const { code, output } = guardrail('review-done')
    assert.equal(code, 1)
    assert.match(output, /conflicts, so main did not change\. Create a correction ticket in T-3/)
    assert.equal(inMain('a.txt'), 'other feature')
    assert.equal(git('status', '--porcelain'), '')
    assert.equal(status(), 'in_review')
  })

  test('B5: uncommitted changes of a person in the same file stay, and the feature waits', () => {
    const { guardrail, inMain, status, project } = createReview()
    writeFileSync(join(project, 'a.txt'), 'draft of the person\n')
    const { code, output } = guardrail('review-done')
    assert.equal(code, 1)
    assert.match(output, /A person must commit or remove its changes\. Call ask_for_help/)
    assert.equal(inMain('a.txt'), 'original')
    assert.equal(readFileSync(join(project, 'a.txt'), 'utf8'), 'draft of the person\n')
    assert.equal(status(), 'in_review')
  })

  test('B5: uncommitted changes in a different file do not stop the merge', () => {
    const { guardrail, inMain, project } = createReview()
    writeFileSync(join(project, 'b.txt'), 'draft of the person\n')
    const { code, output } = guardrail('review-done')
    assert.equal(code, 0, output)
    assert.equal(inMain('a.txt'), 'feature')
    assert.equal(readFileSync(join(project, 'b.txt'), 'utf8'), 'draft of the person\n')
  })

  test('B5: a main checkout on a different branch stops the merge', () => {
    const { guardrail, git, inMain } = createReview()
    git('switch', '--quiet', '--create', 'draft')
    const { code, output } = guardrail('review-done')
    assert.equal(code, 1)
    assert.match(output, /is not on the branch main\. Call ask_for_help/)
    assert.equal(inMain('a.txt'), 'original')
  })

  test('B4: a feature without a branch closes without a merge', () => {
    const { guardrail, git, status, review } = createReview()
    execFileSync('git', ['switch', '--quiet', '--detach'], { cwd: review })
    git('branch', '--quiet', '-D', 'feature/T-3')
    const { code, output } = guardrail('review-done')
    assert.equal(code, 0, output)
    assert.equal(status(), 'done')
  })

  test('B6: a reviewer with a commit in the feature is refused', () => {
    const { guardrail, commit } = createReview()
    assert.equal(guardrail('other-author').code, 0)
    commit('RS-2', { 'b.txt': 'reviewer\n' })
    const { code, output } = guardrail('other-author')
    assert.equal(code, 1)
    assert.match(output, /a different agent must review it/)
  })

  test('B6: a merge of main by the reviewer is not work on the feature', () => {
    const { guardrail, git, project, review } = createReview()
    writeFileSync(join(project, 'b.txt'), 'other feature\n')
    git('commit', '--quiet', '--all', '--message', 'other feature')
    execFileSync('git', ['merge', '--quiet', '--no-edit', 'main'], { cwd: review, env: { ...process.env, GIT_AUTHOR_NAME: 'RS-2' } })
    assert.equal(guardrail('other-author').code, 0)
  })

  /** Runs the two commands that the guardrail prints, as the reviewer does. The ticket for Ana is T-5. */
  function requestApproval(lpm: (...args: string[]) => string, output: string): void {
    const title = /'(Approve the protected files at \w+)'/.exec(output)?.[1] ?? ''
    lpm('new', 'review', title, '--parent', 'T-3', '--assignee', 'RS-1', '--status', 'ready')
    lpm('conditions', 'add', 'T-5', 'human', '--run', 'test -z "$ASM_TICKET"')
  }

  test('B7: a feature without a change of a protected file needs no approval', () => {
    const { guardrail } = createReview()
    assert.equal(guardrail('approval-paths').code, 0)
  })

  test('B7: a change of a protected file waits for a person, and then the feature can merge', () => {
    const { guardrail, lpm, startReview, inMain } = createReview({ '.asm/config.yml': 'changed\n' })
    const { code, output } = guardrail('approval-paths')
    assert.equal(code, 1)
    assert.match(output, /^\.asm\/config\.yml$/m)

    requestApproval(lpm, output)
    // The feature has an open ticket, so the review can end. It starts again after the approval.
    assert.deepEqual([guardrail('approval-paths').code, guardrail('review-done').code, inMain('.asm/config.yml')], [0, 0, 'original'])

    lpm('task', 'done', 'T-5')
    startReview()
    assert.equal(guardrail('approval-paths').code, 0)
    assert.equal(guardrail('review-done').code, 0)
    assert.equal(inMain('.asm/config.yml'), 'changed')
  })

  test('B7: an agent cannot give the approval', () => {
    const { guardrail, lpm, project } = createReview({ '.asm/config.yml': 'changed\n' })
    requestApproval(lpm, guardrail('approval-paths').output)
    const { stdout } = spawnSync('lpm', ['task', 'done', 'T-5'], { cwd: project, env: { ...process.env, ASM_TICKET: 'T-3', LPM_USER: 'RS-2' }, encoding: 'utf8' })
    assert.match(stdout, /FAILED `human`/)
    assert.notEqual(readIssue(project, 'T-5').status, 'done')
  })

  test('B7: an approval is not valid after a later change of a protected file', () => {
    const { guardrail, lpm, startReview, commit } = createReview({ '.asm/config.yml': 'changed\n' })
    requestApproval(lpm, guardrail('approval-paths').output)
    lpm('task', 'done', 'T-5')
    commit('RS-3', { '.asm/config.yml': 'changed again\n' })
    startReview()
    assert.equal(guardrail('approval-paths').code, 1)
  })
})
