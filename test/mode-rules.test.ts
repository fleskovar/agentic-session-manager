import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { PermissionMode } from '../src/domain/control.ts'
import { ModeRules, type ModeDecision } from '../src/domain/mode-rules.ts'
import type { PermissionEffect, PermissionRule } from '../src/domain/session.ts'

// Requirements M1 to M4 of docs/specification.md. OpenCode refuses a call with a "deny" rule before these rules.

const decide = (mode: PermissionMode, action: string, resources: string[], rules: PermissionRule[] = [], effect: PermissionEffect = 'ask') =>
  new ModeRules(rules).decide(mode, { action, resources, effect })

const MODES = ['manual', 'accept_edits', 'plan', 'allow_all', 'auto'] as const

/** One line of the table: the decision in each mode, in the order of MODES. */
const TABLE: [name: string, action: string, resource: string, ...decisions: ModeDecision[]][] = [
  ['read a file', 'read', 'src/a.ts', 'allow', 'allow', 'allow', 'allow', 'allow'],
  ['search for a text', 'grep', 'TODO', 'allow', 'allow', 'allow', 'allow', 'allow'],
  ['search for a file', 'glob', '**/*.ts', 'allow', 'allow', 'allow', 'allow', 'allow'],
  ['read a skill', 'skill', 'lookup', 'allow', 'allow', 'allow', 'allow', 'allow'],
  ['start a sub-agent', 'subagent', 'explore', 'allow', 'allow', 'allow', 'allow', 'allow'],
  ['ask the person', 'question', '*', 'allow', 'allow', 'allow', 'allow', 'allow'],
  ['edit a file', 'edit', 'src/a.ts', 'ask', 'allow', 'deny', 'allow', 'allow'],
  ['command that only reads', 'shell', 'git status --short', 'ask', 'ask', 'allow', 'allow', 'allow'],
  ['other command', 'shell', 'npm test', 'ask', 'ask', 'deny', 'allow', 'judge'],
  ['web page', 'webfetch', 'https://example.com', 'ask', 'ask', 'deny', 'allow', 'judge'],
  ['web search', 'websearch', 'node', 'ask', 'ask', 'deny', 'allow', 'judge'],
  ['MCP tool', 'board_add_comment', '*', 'ask', 'ask', 'deny', 'allow', 'judge'],
  ['folder outside the project', 'external_directory', '/etc/*', 'ask', 'ask', 'deny', 'allow', 'judge'],
  ['file .env', 'read', 'app/.env', 'ask', 'ask', 'ask', 'ask', 'ask'],
  ['file .env.local', 'read', '.env.local', 'ask', 'ask', 'ask', 'ask', 'ask'],
  ['file .env.example', 'read', '.env.example', 'allow', 'allow', 'allow', 'allow', 'allow'],
]

for (const [name, action, resource, ...decisions] of TABLE) {
  test(`M1: ${name}`, () => {
    assert.deepEqual(MODES.map((mode) => decide(mode, action, [resource])), decisions)
  })
}

test('M2: a rule of the session has priority over the mode', () => {
  const rule = (action: string, resource: string, effect: PermissionEffect) => ({ action, resource, effect })
  assert.equal(decide('manual', 'shell', ['npm test'], [rule('shell', 'npm test', 'allow')]), 'allow')
  assert.equal(decide('plan', 'shell', ['npm test'], [rule('shell', 'npm test', 'allow')]), 'allow')
  assert.equal(decide('allow_all', 'shell', ['npm publish'], [rule('shell', 'npm publish*', 'ask')]), 'ask')
  assert.equal(decide('allow_all', 'shell', ['git push'], [rule('shell', 'git push*', 'deny')]), 'deny')
  assert.equal(decide('manual', 'read', ['.env'], [rule('read', '*.env', 'allow')]), 'allow')
})

test('M2: the last rule that matches decides', () => {
  const rules: PermissionRule[] = [{ action: 'shell', resource: '*', effect: 'allow' }, { action: '*', resource: 'npm *', effect: 'ask' }]
  assert.equal(decide('allow_all', 'shell', ['npm test'], rules), 'ask')
  assert.equal(decide('allow_all', 'shell', ['npm test'], rules.toReversed()), 'allow')
})

// As in OpenCode: "*" is any text, "?" is one character, and " *" at the end also matches the command alone.
test('M2: a rule matches the same calls as in OpenCode', () => {
  const isAllowed = (resource: string, command: string) => decide('manual', 'shell', [command], [{ action: 'shell', resource, effect: 'allow' }]) === 'allow'
  assert.ok(isAllowed('npm *', 'npm'))
  assert.ok(isAllowed('npm *', 'npm test'))
  assert.ok(!isAllowed('npm *', 'npmx'))
  assert.ok(isAllowed('a?c', 'abc'))
  assert.ok(!isAllowed('a.c', 'abc'))
  assert.ok(isAllowed('echo *', 'echo a\nb'))
})

test('M2: with plan, no rule and no earlier approval lets the agent edit', () => {
  assert.equal(decide('plan', 'edit', ['a.ts'], [{ action: 'edit', resource: '*', effect: 'allow' }]), 'deny')
  assert.equal(decide('plan', 'edit', ['a.ts'], [], 'allow'), 'deny')
})

test('M3: "Always allow" of OpenCode needs no new approval', () => {
  assert.equal(decide('manual', 'shell', ['npm test'], [], 'allow'), 'allow')
})

test('M4: in auto, a judgement comes after a question and before a permission', () => {
  assert.equal(decide('auto', 'shell', ['git status', 'npm test']), 'judge')
  assert.equal(decide('auto', 'shell', ['npm test', 'npm publish'], [{ action: 'shell', resource: 'npm publish', effect: 'ask' }]), 'ask')
  assert.equal(decide('auto', 'shell', ['npm test'], [{ action: 'shell', resource: 'npm test', effect: 'allow' }]), 'allow')
})

test('M4: the strictest part of a command decides', () => {
  const rules: PermissionRule[] = [{ action: 'shell', resource: 'npm test', effect: 'allow' }]
  assert.equal(decide('plan', 'shell', ['git status', 'npm test'], rules), 'allow')
  assert.equal(decide('plan', 'shell', ['git status', 'rm a.ts'], rules), 'deny')
  assert.equal(decide('manual', 'shell', ['npm test', 'rm a.ts'], rules), 'ask')
  assert.equal(decide('manual', 'shell', []), 'ask')
})

const ONLY_READ = ['ls', 'ls -la src', 'pwd', 'git log --oneline -5', 'git diff HEAD~1 -- src/a.ts', 'git show main:src/a.ts', 'git branch --show-current', 'head -20 README.md', 'wc -l src/a.ts']
const NOT_ONLY_READ = [
  'git push', 'git statusx', 'git branch new', 'lsof', 'git log > a.txt', 'git log &> a.txt', '> a.txt', 'git log $(touch a)', 'git log `touch a`', 'GIT_EXTERNAL_DIFF=./a git diff',
  'git diff --output=a.txt', 'git diff --ext-diff', 'ls /etc', 'ls ~/', 'ls ../other', 'ls src/../../other', 'head .env', 'head app/.env.local', 'head .e*', 'head --lines=5 --x=/etc/passwd', 'git show HEAD:.env', 'ls\nrm a',
]

for (const command of ONLY_READ) test(`M4: "${command}" only reads`, () => assert.equal(decide('plan', 'shell', [command]), 'allow'))
for (const command of NOT_ONLY_READ) test(`M4: ${JSON.stringify(command)} is not in the list`, () => assert.equal(decide('plan', 'shell', [command]), 'deny'))
