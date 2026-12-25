import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parse } from 'yaml'
import { toOpenCodeAgent } from '../src/infrastructure/opencode/agent-file.ts'

function convertedHeader(header: string): Record<string, unknown> {
  const { text } = toOpenCodeAgent(`---\n${header}\n---\nBody.\n`)
  const [, yaml = ''] = /^---\n([\s\S]*?)\n---\nBody\.\n$/.exec(text) ?? []
  return parse(yaml)
}

const allow = (action: string) => ({ action, resource: '*', effect: 'allow' })
const DENY_ALL = { action: '*', resource: '*', effect: 'deny' }

test('an agent without a mode becomes a subagent', () => {
  assert.deepEqual(convertedHeader('name: helper'), { name: 'helper', mode: 'subagent' })
})

test('an agent with a mode keeps it', () => {
  assert.equal(convertedHeader('name: helper\nmode: primary').mode, 'primary')
})

test('a tools list becomes permissions that deny all other tools', () => {
  const header = convertedHeader('name: helper\ntools: Read, Grep')
  assert.equal(header.tools, undefined)
  assert.deepEqual(header.permissions, [DENY_ALL, allow('external_directory'), allow('read'), allow('grep')])
})

test('Edit and Write become one edit permission', () => {
  assert.deepEqual(convertedHeader('tools: [Edit, Write]').permissions, [DENY_ALL, allow('external_directory'), allow('edit')])
})

test('the name of an MCP tool changes to the OpenCode form', () => {
  assert.deepEqual(convertedHeader('tools: mcp__light-plan__next_tasks').permissions, [DENY_ALL, allow('external_directory'), allow('light-plan_next_tasks')])
})

test('an unknown tool stays denied and is reported', () => {
  const { text, unknownTools } = toOpenCodeAgent('---\ntools: Read, Bash(git log:*)\n---\nBody.\n')
  assert.deepEqual(unknownTools, ['Bash(git log:*)'])
  assert.ok(!text.includes('shell'))
})

test('a model name without a provider is deleted, so the agent uses the model of the session', () => {
  assert.equal(convertedHeader('name: helper\nmodel: sonnet').model, undefined)
  assert.equal(convertedHeader('name: helper\nmodel: anthropic/claude-haiku-5-5').model, 'anthropic/claude-haiku-5-5')
})

test('a file without a header does not change', () => {
  assert.equal(toOpenCodeAgent('Body.\n').text, 'Body.\n')
})
