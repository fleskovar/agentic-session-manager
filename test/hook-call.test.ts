import assert from 'node:assert/strict'
import { symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import type { GuardrailEvent } from '../src/domain/guardrail.ts'
import { HookCall } from '../src/infrastructure/claude/hook-call.ts'
import { createFolder } from './support.ts'

const call = (changes: Record<string, unknown>) => HookCall.read(JSON.stringify({ hook_event_name: 'PreToolUse', session_id: 'c1', cwd: '/work', ...changes }))
const toolEvent = (tool_name: string, tool_input: Record<string, unknown>) => ({ ...call({ tool_name, tool_input }).event() })

describe('a hook call of Claude Code', () => {
  // H25: the same guardrail must work in the two harnesses.
  const cases: [string, Record<string, unknown>, string, Record<string, unknown>][] = [
    ['Bash', { command: 'ls', run_in_background: true }, 'shell', { command: 'ls', background: true }],
    ['Monitor', { command: 'tail -f x' }, 'shell', { command: 'tail -f x' }],
    ['Read', { file_path: '/work/a', offset: 1 }, 'read', { path: '/work/a', offset: 1 }],
    ['Write', { file_path: '/work/a', content: 'x' }, 'write', { path: '/work/a', content: 'x' }],
    ['Edit', { file_path: '/work/a', old_string: 'x', new_string: 'y', replace_all: true }, 'edit', { path: '/work/a', oldString: 'x', newString: 'y', replaceAll: true }],
    ['NotebookEdit', { notebook_path: '/work/a.ipynb', new_source: 'x' }, 'edit', { path: '/work/a.ipynb', new_source: 'x' }],
    ['Grep', { pattern: 'x', path: '/work', glob: '*.ts' }, 'grep', { pattern: 'x', path: '/work', include: '*.ts' }],
    ['Agent', { subagent_type: 'reviewer', prompt: 'x' }, 'subagent', { agent: 'reviewer', prompt: 'x' }],
    ['Skill', { skill: 'review' }, 'skill', { id: 'review' }],
    // The input of an MCP tool has its own names, which are the same in OpenCode.
    ['mcp__light-plan__get', { file_path: 'x' }, 'light-plan_get', { file_path: 'x' }],
    // OpenCode has no such tool.
    ['EnterWorktree', { path: 'x' }, 'EnterWorktree', { path: 'x' }],
  ]
  for (const [name, input, tool, expected] of cases) {
    test(`${name} has the name and the input of OpenCode`, () => {
      assert.deepEqual(toolEvent(name, input), { hook: 'before-tool', tool, input: expected })
    })
  }

  test('each event of Claude Code is an event of a guardrail', () => {
    const hookOf = (hook_event_name: string) => (call({ hook_event_name, tool_name: 'Bash', tool_input: {} }).event() as GuardrailEvent | undefined)?.hook
    assert.deepEqual(['PreToolUse', 'PostToolUse', 'PostToolUseFailure', 'Stop'].map(hookOf), ['before-tool', 'after-tool', 'after-tool', 'stop'])
    // Its guardrails run before the first event of a conversation, and not at each message.
    assert.equal(hookOf('UserPromptSubmit'), undefined)
  })

  test('the first stop after a message starts a new sequence of blocks', () => {
    assert.equal(call({ hook_event_name: 'Stop', stop_hook_active: false }).isNewAnswer(), true)
    assert.equal(call({ hook_event_name: 'Stop', stop_hook_active: true }).isNewAnswer(), false)
    assert.equal(call({ tool_name: 'Bash', tool_input: {} }).isNewAnswer(), false)
  })

  test('the answer has the form that each event needs', () => {
    const output = (hook_event_name: string, ...answer: Parameters<HookCall['output']>) => call({ hook_event_name }).output(...answer)
    assert.equal(output('Stop', 'allow'), '')
    assert.deepEqual(JSON.parse(output('Stop', 'allow', 'text')), { systemMessage: 'text' })
    assert.deepEqual(JSON.parse(output('Stop', 'deny', 'text')), { decision: 'block', reason: 'text' })
    assert.deepEqual(JSON.parse(output('PostToolUse', 'deny', 'text')), { decision: 'block', reason: 'text' })
    assert.deepEqual(JSON.parse(output('PreToolUse', 'deny', 'text')), { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: 'text' } })
  })
})

describe('what the permission rules check in a hook call', () => {
  // H35: a rule has the same meaning in the two harnesses.
  const resourcesOf = (tool_name: string, tool_input: Record<string, unknown>, project?: string) => call({ tool_name, tool_input }).resources(project).map(({ action, resource }) => `${action} ${resource}`)

  const calls: [string, Record<string, unknown>, string[]][] = [
    ['Edit', { file_path: '/work/docs/a.md' }, ['edit docs/a.md']],
    ['Write', { file_path: '/work/docs/a.md' }, ['edit docs/a.md']],
    ['NotebookEdit', { notebook_path: '/work/a.ipynb' }, ['edit a.ipynb']],
    ['Read', { file_path: '/work/.env' }, ['read .env']],
    // OpenCode has a second action for a file outside the project.
    ['Edit', { file_path: '/other/a.md' }, ['edit /other/a.md', 'external_directory /other/*']],
    ['Bash', { command: 'git push' }, ['shell git push']],
    ['PowerShell', { command: 'git push; ls' }, ['shell git push', 'shell ls']],
    ['Monitor', { command: 'tail -f x' }, ['shell tail -f x']],
    ['Bash', { command: '' }, ['shell *']],
    ['WebFetch', { url: 'https://example.com', prompt: 'x' }, ['webfetch https://example.com']],
    ['WebSearch', { query: 'x' }, ['websearch x']],
    ['Skill', { skill: 'review' }, ['skill review']],
    ['Agent', { subagent_type: 'reviewer' }, ['subagent reviewer']],
    ['Agent', { prompt: 'x' }, ['subagent *']],
    ['Grep', { pattern: 'x' }, ['grep x']],
    ['Glob', { pattern: '*.ts' }, ['glob *.ts']],
    ['AskUserQuestion', { questions: [] }, ['question *']],
    ['mcp__board__get', { id: 'x' }, ['board_get *']],
    ['EnterWorktree', { path: 'x' }, ['EnterWorktree *']],
  ]
  for (const [name, input, expected] of calls) {
    test(`${name} ${JSON.stringify(input)} is ${expected.join(' and ')}`, () => {
      assert.deepEqual(resourcesOf(name, input, '/work'), expected)
    })
  }

  test('without a project, a path is absolute', () => {
    assert.deepEqual(resourcesOf('Edit', { file_path: '/work/a.md' }), ['edit /work/a.md'])
  })

  test('a link does not hide the real path, also of a new file', () => {
    const folder = createFolder({ 'real/x': '' })
    symlinkSync(join(folder, 'real'), join(folder, 'link'))
    assert.deepEqual(resourcesOf('Write', { file_path: join(folder, 'link/new/a.md') }, folder), ['edit real/new/a.md'])
  })

  test('only the hook before a tool call has something to check', () => {
    for (const hook_event_name of ['PostToolUse', 'Stop', 'UserPromptSubmit']) assert.deepEqual(call({ hook_event_name, tool_name: 'Bash', tool_input: { command: 'ls' } }).resources(), [])
  })

  const commands: [string, string[]][] = [
    ['cd x && git push origin main || ls; pwd', ['cd x', 'git push origin main', 'ls', 'pwd']],
    ['git log | head &\ngit push', ['git log', 'head', 'git push']],
    ['npm test 2>&1 | tail', ['npm test 2>&1', 'tail']],
    ['npm test &> log; ls', ['npm test &> log', 'ls']],
    ['git commit -m "a; git push && b" && ls', ['git commit -m "a; git push && b"', 'ls']],
    [`echo 'it | is' \\; git push`, [`echo 'it | is' \\; git push`]],
    ['git \\\n  push', ['git push']],
    ['A=1 B="x y" git push', ['git push']],
    ['(cd x && git push)', ['cd x', 'git push']],
    ['if true; then git push; fi', ['true', 'git push']],
    ['while true\ndo\n  git push\ndone\n# the end', ['true', 'git push']],
    ['echo "$(git push)"', ['echo "$(git push)"', 'git push']],
    ['echo `git push`', ['echo `git push`', 'git push']],
    ["ls # don't\ngit push # can't", ["ls # don't", "git push # can't"]],
    ["echo don't; git push", ['echo don', 't', 'git push']],
    ["cat > a.md <<'END' && ls\ngit push\nEND\npwd", ['cat > a.md', 'ls', 'pwd']],
  ]
  test('a long command with many quotation marks takes no long time', () => {
    const start = Date.now()
    resourcesOf('Bash', { command: `A=${'"a"'.repeat(5000)}` })
    resourcesOf('Bash', { command: 'x <<A "$(`'.repeat(2000) })
    assert.ok(Date.now() - start < 1000, `${Date.now() - start} ms`)
  })

  for (const [command, expected] of commands) {
    test(`the parts of ${JSON.stringify(command)}`, () => {
      assert.deepEqual(resourcesOf('Bash', { command }), expected.map((part) => `shell ${part}`))
    })
  }
})
