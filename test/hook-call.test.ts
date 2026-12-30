import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import type { GuardrailEvent } from '../src/domain/guardrail.ts'
import { HookCall } from '../src/infrastructure/claude/hook-call.ts'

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
