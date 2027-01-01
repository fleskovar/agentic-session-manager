import assert from 'node:assert/strict'
import { globSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'

const SOURCE = join(import.meta.dirname, '../src')
/** The program, its package, its server and its password. */
const CONTACT = /@opencode\/cli|opencode\.exe|\/api\/session|OPENCODE_SERVER_PASSWORD/

// A session that something else starts would have no skills, no guardrails and no plugins of its session type.
test('only the classes OpenCode and AgentConversation start or contact OpenCode', () => {
  const files = globSync('**/*.ts', { cwd: SOURCE }).filter((file) => CONTACT.test(readFileSync(join(SOURCE, file), 'utf8')))
  assert.deepEqual(files.sort(), ['infrastructure/opencode/agent-conversation.ts', 'infrastructure/opencode/open-code.ts'])
})
