import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, describe, test } from 'node:test'
import { startFakeModel, type FakeModel } from './fake-model.ts'
import { createSessionProject } from './session-project.ts'

const guardrail = (name: string) => `.asm/guardrails/${name}/guardrail.yml`

describe('guardrails in a session', { concurrency: 4 }, () => {
  let model: FakeModel
  before(async () => { model = await startFakeModel() })
  after(() => model.close())

  /** The user messages that the agent got after this prompt. */
  const messagesAfter = (prompt: string) => {
    const requests = model.requests.filter(({ messages }) => JSON.stringify(messages).includes(prompt))
    return (requests.at(-1)?.messages ?? []).filter(({ role }) => role === 'user').map(({ content }) => JSON.stringify(content)).slice(1)
  }

  // G1, G2
  test('a TypeScript guardrail sends the agent back until it allows', async () => {
    const { run } = createSessionProject(model, {
      settings: 'guardrails: [twice]\n',
      files: {
        [guardrail('twice')]: 'use: ./guardrail.ts\n',
        '.asm/guardrails/twice/guardrail.ts': `type State = { calls?: number }
export default (_event: unknown, { state }: { state: State }) => {
  state.calls = (state.calls ?? 0) + 1
  return state.calls > 2 ? { verdict: 'allow' } : { verdict: 'block', reason: \`problem \${state.calls}\` }
}`,
      },
    })
    const result = await run('prompt-twice')
    assert.equal(result.code, 0, result.stderr)
    const messages = messagesAfter('prompt-twice')
    assert.equal(messages.length, 2)
    assert.match(messages[0]!, /problem 1/)
    assert.match(messages[1]!, /problem 2/)
  })

  // G4
  test('a guardrail that always blocks ends the session with exit code 1', async () => {
    const { run } = createSessionProject(model, { settings: 'guardrails: [tests]\n', files: { [guardrail('tests')]: 'use: command\nmax_blocks: 1\noptions: { run: "echo 5 tests failed; exit 1" }\n' } })
    const result = await run('prompt-always')
    assert.equal(result.code, 1)
    assert.match(result.stderr, /"tests" failed.*5 tests failed/s)
    assert.equal(messagesAfter('prompt-always').length, 2)
  })

  test('a before-tool guardrail prevents the command', async () => {
    const { project, run } = createSessionProject(model, { settings: 'guardrails: [no]\n', files: { [guardrail('no')]: 'use: command\non: before-tool\nonly_tools: [shell]\noptions: { run: "echo not today; exit 1" }\n' } })
    await run('RUN echo x > created.txt')
    assert.match(model.toolResult('echo x > created.txt'), /not today/)
    assert.throws(() => readFileSync(join(project, 'created.txt')))
  })

  test('a protected file is restored after a shell command, and the tool result tells the agent', async () => {
    const { project, run } = createSessionProject(model, { settings: 'guardrails: [keep]\n', files: { 'kept.txt': 'original', [guardrail('keep')]: 'use: protected-files\noptions: { files: [kept.txt] }\n' } })
    const result = await run('RUN echo changed > kept.txt; echo command-output')
    assert.equal(result.code, 0, result.stderr)
    assert.equal(readFileSync(join(project, 'kept.txt'), 'utf8'), 'original')
    const toolResult = model.toolResult('echo changed > kept.txt')
    assert.match(toolResult, /command-output/)
    assert.match(toolResult, /not permitted.*kept\.txt/s)
  })

  // S9
  test('flags disable and enable guardrails for one session', async () => {
    const { run } = createSessionProject(model, {
      settings: 'guardrails: [red, blue]\n',
      files: { [guardrail('red')]: 'use: command\noptions: { run: exit 1 }\n', [guardrail('blue')]: 'use: command\noptions: { run: exit 1 }\n', [guardrail('extra')]: 'use: command\noptions: { run: echo ran > extra.txt }\n' },
    })
    const result = await run('prompt-flags', '--guardrails-disable', 'red', 'blue', '--guardrails-enable', 'extra')
    assert.equal(result.code, 0, result.stderr)
  })

  // S7
  test('an invalid guardrail stops the start with a clear message', async () => {
    const files = { [guardrail('good')]: 'use: command\noptions: { run: "true" }\n', [guardrail('typo')]: 'use: command\noptions: { rnu: x }\n', [guardrail('unknown')]: 'use: comand\n' }
    const { run } = createSessionProject(model, { files })
    const expected = { absent: /"absent" is not a guardrail\. Available: good, typo, unknown/, typo: /typo\/guardrail\.yml.*options.*rnu/s, unknown: /unknown\/guardrail\.yml.*command, protected-files/s }
    for (const [name, message] of Object.entries(expected)) {
      const result = await run('prompt-invalid', '--guardrails-enable', name)
      assert.equal(result.code, 1)
      assert.match(result.stderr, message)
    }
    assert.match((await run('prompt-invalid', '--guardrails-disable', 'good')).stderr, /"good" is not a guardrail of this session/)
  })

  // S10
  test('session guardrails prints the guardrails of the session type', async () => {
    const { agent } = createSessionProject(model, { settings: 'guardrails: [tests]\n', files: { [guardrail('tests')]: 'description: All tests pass\nuse: command\noptions: { run: npm test }\n' } })
    assert.equal((await agent('session', 'guardrails', 'dev')).stdout, 'tests  stop  All tests pass\n')
  })

  // G12
  test('session guardrails prints each hook with its guardrails in the order in which they run', async () => {
    const { agent } = createSessionProject(model, {
      settings: 'guardrails: [{ use: close, priority: 10 }, tests, keep, guard]\n',
      files: {
        [guardrail('close')]: 'description: Closes\nuse: command\noptions: { run: x }\n',
        [guardrail('tests')]: 'description: Tests\nuse: command\noptions: { run: x }\n',
        [guardrail('keep')]: 'description: Keeps\nuse: protected-files\noptions: { files: [a] }\n',
        [guardrail('guard')]: 'description: Guards\nuse: command\non: [stop, before-tool]\noptions: { run: x }\n',
      },
    })
    const lines = (await agent('session', 'guardrails', 'dev')).stdout.trim().split('\n').map((line) => line.split(/ {2,}/))
    assert.deepEqual(lines, [
      ['keep', 'start', 'Keeps'],
      ['guard', 'before-tool', 'Guards'],
      ['keep', 'after-tool', 'Keeps'],
      ['keep', 'stop', 'Keeps'],
      ['tests', 'stop', 'Tests'],
      ['guard', 'stop', 'Guards'],
      ['close', 'stop (priority 10)', 'Closes'],
    ])
  })

  // G12
  test('a guardrail with a higher priority waits in a session until the others pass', async () => {
    const { project, run } = createSessionProject(model, {
      settings: 'guardrails: [{ use: command, name: close, priority: 1, options: { run: "echo close >> ran.txt" } }, { use: command, name: tests, options: { run: "echo tests >> ran.txt; test $(grep -c tests ran.txt) -gt 1" } }]\n',
    })
    const result = await run('prompt-priority')
    assert.equal(result.code, 0, result.stderr)
    assert.equal(readFileSync(join(project, 'ran.txt'), 'utf8'), 'tests\ntests\nclose\n')
  })

  // OpenCode ignores a plugin that it cannot load. Without a check, the session would look successful.
  test('a session fails when the guardrails did not run', async () => {
    const { run } = createSessionProject(model, {
      settings: 'guardrails: [node-only]\n',
      files: {
        [guardrail('node-only')]: 'use: ./guardrail.ts\n',
        '.asm/guardrails/node-only/guardrail.ts': `if ('Bun' in globalThis) throw new Error('OpenCode cannot load this file')
export default () => ({ verdict: 'allow' })`,
      },
    })
    const result = await run('prompt-no-plugin')
    assert.equal(result.code, 1)
    assert.match(result.stderr, /guardrails did not check the result/)
  })
})
