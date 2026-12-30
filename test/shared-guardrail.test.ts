import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { NO_CLAUDE, runClaude } from './claude-code.ts'
import { startFakeModel } from './fake-model.ts'
import { createSessionProject } from './session-project.ts'
import { createFolder, runAgent, sessionFile } from './support.ts'

// H25: one guardrail.ts works in OpenCode and in Claude Code. The two tests use the same file and expect the same events.

const COMMAND = 'echo forbidden > created.txt'

/** Records its events in the file of the option "log". */
const GUARDRAIL = `import { appendFileSync } from 'node:fs'
export default (event, { options, state, project }) => {
  state.events = (state.events ?? 0) + 1
  appendFileSync(options.log, JSON.stringify({ number: state.events, hook: event.hook, tool: event.tool, command: event.input?.command, project }) + '\\n')
  if (event.hook === 'before-tool' && event.input.command.includes('forbidden')) return { verdict: 'block', reason: 'REASON-OF-THE-TOOL' }
  return event.hook === 'stop' ? { verdict: 'block', reason: 'REASON-OF-THE-STOP' } : { verdict: 'allow' }
}
`
const guardrailFiles = (log: string) => ({
  '.asm/guardrails/shared/guardrail.yml': `use: ./guardrail.ts\non: [start, before-tool, stop]\nonly_tools: [shell]\nmax_blocks: 1\noptions: { log: "${log}" }\n`,
  '.asm/guardrails/shared/guardrail.ts': GUARDRAIL,
})

/** The guardrail refuses the command and sends the agent back two times. The second time, it asks for a report. */
function assertGuarded(project: string, log: string, messages: string): void {
  const events = readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line) as object)
  assert.deepEqual(events, [
    { number: 1, hook: 'start', project },
    { number: 2, hook: 'before-tool', tool: 'shell', command: COMMAND, project },
    { number: 3, hook: 'stop', project },
    { number: 4, hook: 'stop', project },
  ])
  assert.ok(!existsSync(join(project, 'created.txt')))
  assert.match(messages, /REASON-OF-THE-TOOL.*REASON-OF-THE-STOP.*REASON-OF-THE-STOP.*maximum number of attempts for: shared/s)
}

describe('one guardrail in two programs', { concurrency: 2 }, () => {
  test('in OpenCode', async () => {
    const log = join(createFolder({}), 'log')
    const model = await startFakeModel()
    try {
      const { project, run } = createSessionProject(model, { settings: 'guardrails: [shared]\n', files: guardrailFiles(log) })
      const { code, stderr } = await run(`RUN ${COMMAND}`)
      assert.equal(code, 1)
      assert.match(stderr, /"shared" failed: REASON-OF-THE-STOP/)
      assertGuarded(project, log, JSON.stringify(model.requests.at(-1)?.messages))
    } finally {
      model.close()
    }
  })

  test('in Claude Code', { skip: NO_CLAUDE }, async () => {
    const log = join(createFolder({}), 'log')
    const project = createFolder({ ...guardrailFiles(log), [sessionFile('dev')]: 'model: anthropic/some-model\nguardrails: [shared]\n' })
    execFileSync('git', ['init', '--quiet'], { cwd: project })
    const home = createFolder({ '.claude.json': JSON.stringify({ projects: { [project]: { hasTrustDialogAccepted: true } } }) })
    const { code, stderr } = await runAgent(project, ['claude', 'session', 'new', 'dev'], { HOME: home, CLAUDE_CONFIG_DIR: '' })
    assert.equal(code, 0, stderr)
    const { messages, output } = await runClaude(project, home, [{ tool: 'Bash', input: { command: COMMAND, description: 'Test' } }, 'done', 'done', 'my report'])
    assertGuarded(project, log, messages)
    assert.match(output, /"subtype":"informational","content":"Stop says: The agent stopped, but these guardrails fail:.*- shared: REASON-OF-THE-STOP/)
  })
})
