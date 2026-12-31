import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { chmodSync, existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { parse } from 'yaml'
import { Lpm } from '../src/infrastructure/tickets/lpm-program.ts'
import { NO_LPM, readIssue, runLpm } from './lpm-board.ts'
import { createFolder, runAgent } from './support.ts'

// Requirements B8 to B11 of docs/specification.md.

const ROOT = join(import.meta.dirname, '..')

function createProject(files: Record<string, string> = {}) {
  const project = createFolder({ 'src/a.txt': 'a\n', 'test/a.txt': 'a\n', ...files })
  const git = (...args: string[]) => execFileSync('git', args, { cwd: project, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
  git('init', '--quiet', '--initial-branch=main')
  git('config', 'user.name', 'Test')
  git('config', 'user.email', 'test@example.com')
  git('add', '--all')
  git('commit', '--quiet', '--message', 'start')
  const asm = (...args: string[]) => runAgent(project, args)
  const init = async (...options: string[]) => {
    const result = await asm('lpm', 'init', '--yes', '--test-command', 'make "all" && true', ...options)
    assert.equal(result.code, 0, result.stderr)
    return result
  }
  return { project, git, asm, init, lpm: (...args: string[]) => runLpm(project, ...args), read: (path: string) => readFileSync(join(project, path), 'utf8') }
}

/** Creates an epic and one feature from a template of the registry. Returns the ids of the tickets, in order. */
function applyTemplate({ project, lpm }: ReturnType<typeof createProject>, name: string): string[] {
  const { templates } = new Lpm(project).call('list_templates') as { templates: { id: string; description: string | null }[] }
  const template = templates.find(({ description }) => description?.startsWith(`${name}. `))
  assert.ok(template, JSON.stringify(templates))
  const epic = /^Created (\S+)/.exec(lpm('new', 'epic', 'Epic'))?.[1] ?? ''
  lpm('template', 'apply', template.id, '--set', 'title=Refunds', '--set', 'document=refunds', '--under', epic)
  const files = readdirSync(join(project, '.lpm/board'), { recursive: true, encoding: 'utf8' }).filter((path) => path.split('/').length === 4 && path.endsWith('_issue.md'))
  const number = (id: string) => Number(id.split('-').at(-1))
  return files.map((path) => path.split('/').at(-2) ?? '').sort((left, right) => number(left) - number(right))
}

describe('asm lpm init', { concurrency: 5, skip: NO_LPM }, () => {
  test('B8: the board has the answers in its conditions, and the guardrails have them too', async () => {
    const { init, lpm, read } = createProject()
    await init()
    assert.match(lpm('check'), /valid/)
    const { conditions } = parse(read('.lpm/config.yml')) as { conditions: Record<string, { run?: string; changed?: string[] }> }
    assert.equal(conditions['tests-pass']?.run, 'make "all" && true\n')
    // The suggestion is the folder that the project has: "test", and not "tests".
    assert.deepEqual([conditions['source-changed']?.changed, conditions['tests-changed']?.changed, conditions['demo-changed']?.changed], [['src/**'], ['test/**'], ['demos/**']])
    assert.equal((parse(read('.asm/guardrails/tests/guardrail.yml')) as { options: { run: string } }).options.run, 'make "all" && true')
    assert.match(read('.asm/guardrails/approval-paths/guardrail.yml'), /-- '\.asm' '\.claude'$/m)
    assert.match(read('.gitignore'), /^\.lpm\/$/m)
  })

  test('B9: the registry has three templates, and each ticket waits for the one before it', async () => {
    const project = createProject()
    await project.init()
    const list = project.lpm('template', 'list')
    for (const name of ['Feature. ', 'Feature without a design. ', 'Bug. ']) assert.ok(list.includes(name), list)
    const tickets = applyTemplate(project, 'Feature').map((id) => readIssue(project.project, id))
    assert.deepEqual(tickets.map(({ title }) => title), [
      'Approve the requirements of Refunds', 'Design Refunds', 'Approve the design of Refunds', 'Build the classes of Refunds without logic',
      'Write the failing tests of Refunds', 'Implement Refunds', 'Document and release Refunds',
    ])
    assert.deepEqual(tickets.map(({ depends_on }) => depends_on.length), [0, 1, 1, 1, 1, 1, 1])
  })

  test('B9: the command of the last ticket runs in the worktree of the agent, and needs no other approval', async () => {
    const project = createProject()
    await project.init()
    const ticket = applyTemplate(project, 'Bug').at(-1) ?? ''
    project.lpm('new', 'person', 'Bot')
    project.lpm('move', ticket, '--status', 'in_progress', '--assignee', 'RS-1')
    // This program takes the place of cdec, and writes where it runs.
    const tools = createFolder({ cdec: '#!/bin/sh\necho "$@" > cdec-call.txt\n' })
    chmodSync(join(tools, 'cdec'), 0o755)
    const worktree = createFolder({})
    const { options: { run } } = parse(readFileSync(join(ROOT, 'templates/.asm/guardrails/ticket-actions/guardrail.yml'), 'utf8')) as { options: { run: string } }
    const env = { ...process.env, PATH: `${tools}:${process.env.PATH}`, ASM_TICKET: ticket, LPM_BOARD_PATH: join(project.project, '.lpm') }
    const { stdout } = spawnSync('sh', ['-c', run], { cwd: worktree, env, encoding: 'utf8' })
    assert.ok(existsSync(join(worktree, 'cdec-call.txt')), stdout)
    assert.equal(readFileSync(join(worktree, 'cdec-call.txt'), 'utf8'), `snapshot take ${ticket}\n`)
  })

  test('B10: a project with a board does not change', async () => {
    const { project, asm } = createProject({ '.lpm/config.yml': 'mine\n' })
    const { code, stderr } = await asm('lpm', 'init', '--yes', '--test-command', 'true')
    assert.equal(code, 1)
    assert.match(stderr, /has a light-plan board/)
    assert.equal(existsSync(join(project, '.asm')), false)
  })

  test('B10: without the approval of the commands, the project does not change', async () => {
    const { project, asm } = createProject()
    const { code, stderr } = await asm('lpm', 'init', '--test-command', 'true')
    assert.equal(code, 1)
    assert.match(stderr, /cdec snapshot take[^]*--yes/)
    assert.deepEqual([existsSync(join(project, '.lpm')), existsSync(join(project, '.asm'))], [false, false])
  })
})

describe('asm lpm review', { concurrency: 5, skip: NO_LPM }, () => {
  /** The project has the epic 1, the feature 2 and the review 3. The program cdec writes the file and the folder that it sees. */
  async function createReview() {
    const base = createProject({ '.asm/config.yml': '{}\n', '.asm/session_types/dev.session.yml': 'model: fake/fake\n' })
    const { project, git, lpm } = base
    lpm('init', '--template', 'scrum', '--prefix', 'T', '--local', '--no-omni', '--no-git')
    lpm('new', 'program', 'Program')
    lpm('new', 'epic', 'Epic', '--parent', 'T-1')
    lpm('new', 'feature', 'Feature', '--parent', 'T-2')
    lpm('new', 'review', 'Approve the design', '--parent', 'T-3')
    git('add', '--all')
    git('commit', '--quiet', '--message', 'board')
    const log = join(createFolder({}), 'log.txt')
    const tools = createFolder({ cdec: `#!/bin/sh\necho "$1 $(cat src/a.txt)" >> ${log}\n` })
    chmodSync(join(tools, 'cdec'), 0o755)
    const review = (ticket: string) => runAgent(project, ['lpm', 'review', ticket], { PATH: `${tools}:${process.env.PATH}` })
    /** Commits a design to the branch of the feature, in the worktree of an agent. */
    const agent = join(createFolder({}), 'agent')
    git('worktree', 'add', '--quiet', '-b', 'agent-home', agent)
    const design = (text: string) => {
      writeFileSync(join(agent, 'src/a.txt'), `${text}\n`)
      execFileSync('git', ['commit', '--quiet', '--all', '--message', text], { cwd: agent })
    }
    const inAgent = (...args: string[]) => execFileSync('git', args, { cwd: agent, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
    return { ...base, review, design, inAgent, log: () => readFileSync(log, 'utf8') }
  }

  test('B11: the viewer starts on the last commit of the feature, while an agent has the branch', async () => {
    const { review, design, inAgent, log } = await createReview()
    inAgent('switch', '--quiet', '--create', 'feature/T-3')
    design('first design')
    const first = await review('T-4')
    assert.equal(first.code, 0, first.stderr)
    design('second design')
    const second = await review('T-4')
    assert.equal(second.code, 0, second.stderr)
    assert.equal(log(), 'ui first design\nui second design\n')
  })

  test('B11: changes in the worktree "review" stop the command', async () => {
    const { project, review, inAgent, git } = await createReview()
    inAgent('branch', 'feature/T-3')
    assert.equal((await review('T-4')).code, 0)
    const [, folder = ''] = /worktree (\S+\/review)$/m.exec(git('worktree', 'list', '--porcelain')) ?? []
    writeFileSync(join(folder, 'note.txt'), 'my note\n')
    const { code, stderr } = await review('T-4')
    assert.equal(code, 1, project)
    assert.match(stderr, /note\.txt/)
  })

  test('B11: a feature without a branch, and a ticket outside a feature, stop with a message', async () => {
    const { review } = await createReview()
    const noBranch = await review('T-4')
    assert.equal(noBranch.code, 1)
    assert.match(noBranch.stderr, /feature\/T-3\. It does not exist before/)
    const noFeature = await review('T-2')
    assert.equal(noFeature.code, 1)
    assert.match(noFeature.stderr, /T-2 is not in a feature/)
  })
})
