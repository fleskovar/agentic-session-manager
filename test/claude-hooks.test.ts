import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { NO_CLAUDE, runClaude } from './claude-code.ts'
import { createFolder, runAgent, sessionFile } from './support.ts'

// Requirements H6, H8 and H23 to H34 of docs/specification.md. The tests start the commands that "asm claude session new"
// writes in the settings, with the input that Claude Code gives them. The last tests use the real Claude Code.

const SETTINGS = '.claude/settings.local.json'
const ALLOWS = `export default () => ({ verdict: 'allow' })\n`
const BLOCKS = `export default () => ({ verdict: 'block', reason: 'not good' })\n`
/** Blocks until the project has the file "good". */
const NEEDS_FILE = `import { existsSync } from 'node:fs'
export default (_event, { project }) => existsSync(project + '/good') ? { verdict: 'allow' } : { verdict: 'block', reason: 'no good in ' + project }\n`

interface ProjectOptions {
  /** The settings and the code of each guardrail. The session type "dev" uses all of them. */
  guardrails?: Record<string, { settings?: string; code: string }>
  /** More lines of the session type. */
  type?: string
  files?: Record<string, string>
}

interface HookPlace {
  /** The checkout whose settings have the hook. */
  checkout?: string
  /** The start folder of the conversation. */
  start?: string
}

interface HookAnswer {
  code: number | null
  stderr: string
  output: Record<string, any>
}

/** A committed project with the session type "dev", and an empty home folder. */
function createProject({ guardrails = {}, type = '', files = {} }: ProjectOptions = {}) {
  const guardrailFiles = Object.entries(guardrails).flatMap(([name, { settings = '', code }]) => [
    [`.asm/guardrails/${name}/guardrail.yml`, `use: ./guardrail.ts\n${settings}`],
    [`.asm/guardrails/${name}/guardrail.ts`, code],
  ])
  const project = createFolder({ [sessionFile('dev')]: `model: anthropic/some-model\nguardrails: [${Object.keys(guardrails).join(', ')}]\n${type}`, ...Object.fromEntries(guardrailFiles), ...files })
  const env: Record<string, string> = { HOME: createFolder({}), CLAUDE_CONFIG_DIR: '', LPM_BOARD_PATH: '', GIT_CONFIG_GLOBAL: '/dev/null' }
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], { cwd: project, env: { ...process.env, ...env }, encoding: 'utf8' })
  git('init', '--quiet', '--initial-branch=main')
  git('add', '--all')
  git('commit', '--quiet', '--message', 'Start')

  const settings = (checkout = project) => JSON.parse(readFileSync(join(checkout, SETTINGS), 'utf8')) as Record<string, any>
  /** Starts the hook as Claude Code does. */
  const startHook = (event: string, input: Record<string, unknown> = {}, { checkout = project, start = checkout }: HookPlace = {}) => {
    const [{ hooks: [entry] }] = settings(checkout).hooks[event]
    const cwd = String(input.cwd ?? checkout)
    const child = spawn(entry.command, entry.args, { cwd, env: { ...process.env, ...env, CLAUDE_PROJECT_DIR: start } })
    child.stdin.end(JSON.stringify({ hook_event_name: event, session_id: 'c1', cwd, ...(event === 'Stop' && { stop_hook_active: true }), ...input }))
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (part) => { stdout += part })
    child.stderr.on('data', (part) => { stderr += part })
    const answer = new Promise<HookAnswer>((resolve) => { child.on('close', (code) => resolve({ code, stderr, output: stdout ? JSON.parse(stdout) : {} })) })
    return { child, answer }
  }
  return {
    project,
    env,
    git,
    settings,
    asm: (...args: string[]) => runAgent(project, ['claude', 'session', ...args], env),
    asmIn: (folder: string, ...args: string[]) => runAgent(folder, ['claude', 'session', ...args], env),
    write: (path: string, text: string) => writeFileSync(join(project, path), text),
    startHook,
    hook: async (...args: Parameters<typeof startHook>) => (await startHook(...args).answer),
    /** Creates a worktree without a session. */
    addWorktree: (name: string) => {
      const folder = join(createFolder({}), name)
      git('worktree', 'add', '--quiet', folder)
      return folder
    },
  }
}

/** A project whose session type is active. */
async function startProject(options: ProjectOptions) {
  const project = createProject(options)
  const { code, stderr, stdout } = await project.asm('new', 'dev')
  assert.equal(code, 0, stderr)
  return { ...project, stdout, stderr }
}

const bash = (command: string) => ({ tool_name: 'Bash', tool_input: { command } })

describe('the guardrails in the hooks of Claude Code', { concurrency: 4 }, () => {
  test('H23, H27: new writes a hook only for the events that a guardrail needs, with absolute paths', async () => {
    const eventsFor = async (on: string) => Object.keys((await startProject({ guardrails: { own: { settings: `on: ${on}\n`, code: ALLOWS } } })).settings().hooks)
    assert.deepEqual(await Promise.all(['stop', 'before-tool', 'after-tool', 'start'].map(eventsFor)), [['Stop'], ['PreToolUse'], ['PostToolUse', 'PostToolUseFailure'], ['UserPromptSubmit', 'PreToolUse']])

    const { settings, asm, project } = await startProject({ guardrails: { own: { code: ALLOWS } } })
    const [{ hooks: [{ command, args, onFailure }] }] = settings().hooks.Stop
    assert.ok([command, args[0]].every((path) => path.startsWith('/') && existsSync(path)))
    assert.equal(onFailure, 'block')
    assert.equal(settings().env.CLAUDE_CODE_STOP_HOOK_BLOCK_CAP, '0')
    assert.equal((await asm('end')).code, 0)
    assert.ok(!existsSync(join(project, '.claude')))
  })

  test('H11: end keeps the hooks of the person', async () => {
    const own = { hooks: { Stop: [{ hooks: [{ type: 'command', command: 'mine' }] }] } }
    const { asm, project, write, settings } = createProject({ guardrails: { own: { code: ALLOWS } } })
    mkdirSync(join(project, '.claude'))
    write(SETTINGS, JSON.stringify(own))
    assert.equal((await asm('new', 'dev')).code, 0)
    assert.equal(settings().hooks.Stop.length, 2)
    assert.doesNotMatch((await asm('status')).stdout, /does not have the value/)
    assert.equal((await asm('end')).code, 0)
    assert.deepEqual(settings(), own)
  })

  test('H1, H6, H24: new and status print the guardrails for each hook, and new names those of the project that are not active', async () => {
    const guardrails = { first: { settings: 'on: [start, stop]\npriority: 2\n', code: ALLOWS }, second: { code: ALLOWS } }
    const { asm, stdout } = await startProject({ guardrails, files: { '.asm/guardrails/other/guardrail.yml': 'use: command\noptions: { run: "true" }\n' } })
    for (const text of [stdout, (await asm('status')).stdout]) assert.match(text, /Guardrails:\n +first +start \(priority 2\)\n +second +stop\n +first +stop \(priority 2\)\n/)
    assert.match(stdout, /not active: other\./)

    const changed = await asm('new', 'dev', '--guardrails-enable', 'other', '--guardrails-disable', 'first')
    assert.match(changed.stdout, /Guardrails:\n +second +stop\n +other +stop\n/)
    assert.match(changed.stdout, /not active: first\./)
    const unknown = await asm('new', 'dev', '--guardrails-disable', 'nothing')
    assert.equal(unknown.code, 1)
    assert.match(unknown.stderr, /"nothing" is not a guardrail/)
  })

  test('H4: a guardrail that does not load stops new, and the earlier session stays', async () => {
    const { asm, settings, write } = await startProject({ guardrails: { own: { code: ALLOWS } } })
    const before = settings()
    write('.asm/guardrails/own/guardrail.ts', 'export default (')
    const { code, stderr } = await asm('new', 'dev')
    assert.equal(code, 1)
    assert.match(stderr, /^The guardrail "own" cannot start: /m)
    assert.deepEqual(settings(), before)
  })

  test('H8: a guardrail without its package stops new before the first change', async () => {
    const { asm, project } = createProject({ guardrails: { own: { settings: 'dependencies: { npm: [a-package-that-is-missing] }\n', code: ALLOWS } }, files: { 'package.json': '{}' } })
    const { code, stderr } = await asm('new', 'dev')
    assert.equal(code, 1)
    assert.match(stderr, /a-package-that-is-missing.*asm guardrails install/s)
    assert.ok(!existsSync(join(project, '.claude')))
  })

  test('new and status tell the person when the settings turn off all hooks', async () => {
    const { asm, stdout } = await startProject({ guardrails: { own: { code: ALLOWS } }, files: { '.claude/settings.json': '{"disableAllHooks": true}' } })
    for (const text of [stdout, (await asm('status')).stdout]) assert.match(text, /guardrails do not run.*disableAllHooks/)
  })

  test('H25: a guardrail gets the event, the options and the project folder of OpenCode, and its text does not change the answer', async () => {
    const code = `export default (event, context) => {
  console.log('some text')
  return { verdict: 'block', reason: JSON.stringify({ ...event, options: context.options, project: context.project, tools: context.tools, cwd: process.cwd() }) }
}\n`
    const { hook, project } = await startProject({ guardrails: { own: { settings: 'on: [before-tool, after-tool]\nonly_tools: [edit]\noptions: { a: 1 }\n', code } }, files: { '.asm/config.yml': 'tools: { python: py }\n', 'sub/x': '' } })
    const input = { cwd: join(project, 'sub'), tool_name: 'Edit', tool_input: { file_path: '/x', old_string: 'a', new_string: 'b' } }
    const expected = { tool: 'edit', input: { path: '/x', oldString: 'a', newString: 'b' }, options: { a: 1 }, project, tools: { python: 'py' }, cwd: project }
    const eventIn = (reason: string) => JSON.parse(reason.replace('Guardrail "own": ', ''))

    const { hookSpecificOutput } = (await hook('PreToolUse', input)).output
    assert.equal(hookSpecificOutput.permissionDecision, 'deny')
    assert.deepEqual(eventIn(hookSpecificOutput.permissionDecisionReason), { hook: 'before-tool', ...expected })
    for (const event of ['PostToolUse', 'PostToolUseFailure']) {
      const { decision, reason } = (await hook(event, input)).output
      assert.equal(decision, 'block')
      assert.deepEqual(eventIn(reason), { hook: 'after-tool', ...expected })
    }
    assert.deepEqual((await hook('PreToolUse', bash('ls'))).output, {})
  })

  test('H26: a change in guardrail.ts applies at the next hook', async () => {
    const { hook, write } = await startProject({ guardrails: { own: { code: ALLOWS } } })
    assert.deepEqual((await hook('Stop')).output, {})
    write('.asm/guardrails/own/guardrail.ts', BLOCKS)
    assert.deepEqual((await hook('Stop')).output, { decision: 'block', reason: 'Guardrail "own": not good' })
  })

  test('H28: after max_blocks blocks the agent writes a report, then it stops and the person reads which guardrail fails', async () => {
    const { hook } = await startProject({ guardrails: { own: { settings: 'max_blocks: 10\n', code: BLOCKS }, fine: { code: ALLOWS } } })
    const answers = []
    for (let count = 0; count < 12; count += 1) answers.push((await hook('Stop', { stop_hook_active: count > 0 })).output)
    assert.deepEqual(answers.map(({ decision }) => decision), [...Array(11).fill('block'), undefined])
    assert.doesNotMatch(answers[9]!.reason, /report/)
    assert.match(answers[10]!.reason, /maximum number of attempts for: own.*report/s)
    assert.deepEqual(answers[11], { systemMessage: 'The agent stopped, but these guardrails fail:\n- own: not good' })
  })

  test('H27, H28: a new message starts the count again, also when the person stopped the report', async () => {
    const { hook } = await startProject({ guardrails: { own: { settings: 'max_blocks: 1\n', code: BLOCKS } } })
    await hook('Stop', { stop_hook_active: false })
    assert.match((await hook('Stop')).output.reason, /report/)
    const { output } = await hook('Stop', { stop_hook_active: false })
    assert.equal(output.decision, 'block')
    assert.doesNotMatch(output.reason, /report/)
  })

  test('H29: two conversations have their own records, and a conversation keeps them until the session type changes', async () => {
    const code = `export default (_event, { state }) => { state.calls = (state.calls ?? 0) + 1; return { verdict: 'block', reason: 'call ' + state.calls } }\n`
    const { hook, asm } = await startProject({ guardrails: { own: { code } } })
    const reasonFor = async (session_id: string) => (await hook('Stop', { session_id })).output.reason
    assert.match(await reasonFor('a'), /call 1$/)
    assert.match(await reasonFor('a'), /call 2$/)
    assert.match(await reasonFor('b'), /call 1$/)
    assert.match(await reasonFor('a'), /call 3$/)
    assert.equal((await asm('new', 'dev')).code, 0)
    assert.match(await reasonFor('a'), /call 1$/)
  })

  test('H29: parallel tool calls of one conversation lose no record', async () => {
    const code = `import { setTimeout as sleep } from 'node:timers/promises'
export default async (_event, { state }) => { const calls = (state.calls ?? 0) + 1; await sleep(50); state.calls = calls; return { verdict: 'block', reason: 'call ' + calls } }\n`
    const { hook } = await startProject({ guardrails: { own: { settings: 'on: after-tool\n', code } } })
    const reasons = await Promise.all(Array.from({ length: 5 }, async () => (await hook('PostToolUse', bash('ls'))).output.reason as string))
    assert.deepEqual(reasons.map((reason) => reason.slice(-1)).sort(), ['1', '2', '3', '4', '5'])
  })

  test('H30: a "start" guardrail that blocks refuses each message and each tool call until it passes, and then runs no more', async () => {
    const { hook, write, project } = await startProject({ guardrails: { own: { settings: 'on: [start]\n', code: NEEDS_FILE } } })
    for (let count = 0; count < 2; count += 1) assert.deepEqual((await hook('UserPromptSubmit', { prompt: 'x' })).output, { decision: 'block', reason: `The guardrails cannot run.\nGuardrail "own": no good in ${project}` })
    assert.equal((await hook('PreToolUse', bash('ls'))).output.hookSpecificOutput.permissionDecision, 'deny')
    write('good', '')
    assert.deepEqual((await hook('UserPromptSubmit', { prompt: 'x' })).output, {})
    rmSync(join(project, 'good'))
    assert.deepEqual((await hook('UserPromptSubmit', { prompt: 'x' })).output, {})
    assert.match((await hook('UserPromptSubmit', { prompt: 'x', session_id: 'other' })).output.reason, /no good/)
  })

  test('H31: a guardrail that throws an error blocks and shows the error', async () => {
    const { hook } = await startProject({ guardrails: { own: { settings: 'on: [before-tool, stop]\n', code: `export default () => { throw new Error('broken') }\n` } } })
    assert.match((await hook('Stop')).output.reason, /"own": The guardrail has an error: broken/)
    assert.match((await hook('PreToolUse', bash('ls'))).output.hookSpecificOutput.permissionDecisionReason, /broken/)
  })

  test('H31: a guardrail that is slower than guardrail_timeout blocks, and the hook ends', async () => {
    const { hook } = await startProject({ guardrails: { own: { code: `export default () => new Promise((resolve) => setTimeout(resolve, 30_000))\n` } }, type: 'claude: { guardrail_timeout: 1s }\n' })
    const start = Date.now()
    assert.match((await hook('Stop')).output.reason, /"own": .*time limit of 1 seconds/)
    assert.ok(Date.now() - start < 8000)
  })

  test('H31: when asm cannot run the guardrails, it refuses the tool call, and lets the agent stop with a message for the person', async () => {
    const { hook, env } = await startProject({ guardrails: { own: { settings: 'on: [before-tool, stop]\n', code: ALLOWS } } })
    rmSync(join(env.HOME!, '.asm'), { recursive: true })
    assert.match((await hook('PreToolUse', bash('ls'))).output.hookSpecificOutput.permissionDecisionReason, /record.*is missing/s)
    const { output } = await hook('Stop')
    assert.match(output.systemMessage, /record.*is missing/s)
    assert.equal(output.decision, undefined)
  })

  test('a stopped hook also stops the commands of its guardrails', async () => {
    const { startHook, project } = await startProject({ guardrails: { own: { code: `export default async (_event, { run }) => { await run('touch started; sleep 2; touch late'); return { verdict: 'allow' } }\n` } } })
    const { child, answer } = startHook('Stop')
    while (!existsSync(join(project, 'started'))) await sleep(20)
    child.kill('SIGTERM')
    assert.notEqual((await answer).code, 0)
    await sleep(2300)
    assert.ok(!existsSync(join(project, 'late')))
  })

  test('H33: without an own session, the guardrails of the main checkout check the files of the worktree', async () => {
    const { hook, write, addWorktree, project } = await startProject({ guardrails: { own: { settings: 'on: [start, stop]\nmax_blocks: 0\n', code: NEEDS_FILE } } })
    write('good', '')
    const worktree = addWorktree('feature')
    assert.deepEqual((await hook('UserPromptSubmit', { prompt: 'x' })).output, {})
    // The agent entered the worktree, so its "start" guardrails run before the first change there.
    assert.match((await hook('PreToolUse', { cwd: worktree, ...bash('ls') }, { start: project })).output.hookSpecificOutput.permissionDecisionReason, new RegExp(`no good in ${worktree}`))
    writeFileSync(join(worktree, 'good'), '')
    assert.deepEqual((await hook('Stop', { cwd: worktree }, { start: worktree })).output, {})
    rmSync(join(worktree, 'good'))
    assert.match((await hook('Stop', { cwd: worktree }, { start: worktree })).output.reason, new RegExp(`no good in ${worktree}`))
    assert.deepEqual((await hook('Stop')).output, {})
  })

  test('H33: in a worktree with its own session, only its guardrails run, and they run one time', async () => {
    const { hook, asmIn, addWorktree, project } = await startProject({
      guardrails: { own: { code: BLOCKS } },
      files: { [sessionFile('other')]: 'model: anthropic/some-model\nguardrails: [{ use: own, name: renamed }]\n' },
    })
    const worktree = addWorktree('feature')
    assert.equal((await asmIn(worktree, 'new', 'other')).code, 0)
    const reason = 'Guardrail "renamed": not good'
    // Claude Code starts the hooks of the two checkouts when the person starts it in the worktree.
    assert.deepEqual((await hook('Stop', { cwd: worktree }, { start: worktree })).output, {})
    assert.equal((await hook('Stop', { cwd: worktree }, { checkout: worktree })).output.reason, reason)
    // Claude Code does not load the hooks of a worktree that the agent enters later.
    assert.equal((await hook('Stop', { cwd: worktree }, { start: project })).output.reason, reason)
    assert.equal((await hook('Stop')).output.reason, 'Guardrail "own": not good')
  })

  test('H33: in a different repository, the guardrails check the checkout of the session', async () => {
    const { hook, project } = await startProject({ guardrails: { own: { code: NEEDS_FILE } } })
    const other = createFolder({ good: '' })
    execFileSync('git', ['init', '--quiet'], { cwd: other })
    for (const cwd of [other, createFolder({ good: '' })]) assert.match((await hook('Stop', { cwd }, { start: project })).output.reason, new RegExp(`no good in ${project}`))
  })

  test('H34: protected-files restores a file that the agent or the person changed', async () => {
    const { asm, hook, write, project } = createProject({
      files: { 'kept.txt': 'original', [sessionFile('keep')]: 'model: anthropic/some-model\nguardrails: [{ use: protected-files, options: { files: [kept.txt] } }]\n' },
    })
    assert.equal((await asm('new', 'keep')).code, 0)
    assert.deepEqual((await hook('UserPromptSubmit', { prompt: 'x' })).output, {})
    write('kept.txt', 'changed')
    assert.match((await hook('PostToolUse', bash('echo changed > kept.txt'))).output.reason, /kept\.txt/)
    assert.equal(readFileSync(join(project, 'kept.txt'), 'utf8'), 'original')
  })
})

describe('the guardrails in the real Claude Code', { skip: NO_CLAUDE, concurrency: 2 }, () => {
  const trust = (home: string, project: string) => writeFileSync(join(home, '.claude.json'), JSON.stringify({ projects: { [project]: { hasTrustDialogAccepted: true } } }))

  test('H28: the limit of Claude Code does not stop the agent before max_blocks', async () => {
    const { project, env, asm } = createProject({ guardrails: { own: { settings: 'max_blocks: 10\n', code: BLOCKS } } })
    trust(env.HOME!, project)
    assert.equal((await asm('new', 'dev')).code, 0)
    const { requests, output } = await runClaude(project, env.HOME!, [])
    assert.equal(requests, 12, 'the first answer, and one more for each of the 11 blocks')
    assert.match(output, /Stop says: The agent stopped, but these guardrails fail:.*- own: not good/)
  })

  test('H33: the guardrails of the main checkout check a worktree that the agent enters', async () => {
    const { project, env, asm, git } = createProject({ guardrails: { own: { settings: 'on: [start, before-tool]\n', code: `export default (event, { project }) => event.tool === 'shell' ? { verdict: 'block', reason: 'CHECKED ' + project } : { verdict: 'allow' }\n` } } })
    trust(env.HOME!, project)
    // The tool EnterWorktree accepts only a worktree in this folder.
    const worktree = join(project, '.claude/worktrees/feature')
    git('worktree', 'add', '--quiet', worktree)
    assert.equal((await asm('new', 'dev')).code, 0)
    const { messages } = await runClaude(project, env.HOME!, [{ tool: 'EnterWorktree', input: { path: worktree } }, { tool: 'Bash', input: { command: 'ls', description: 'Test' } }])
    assert.ok(messages.includes(`CHECKED ${worktree}`), messages.slice(-600))
  })
})
