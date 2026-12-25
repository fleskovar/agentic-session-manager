import assert from 'node:assert/strict'
import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { GuardrailEngine, readOutcome } from '../src/application/guardrail-engine.ts'
import type { GuardrailSettings } from '../src/domain/guardrail.ts'
import { createFolder } from './support.ts'

/** A project with one TypeScript guardrail, and an engine that uses it. */
async function startEngine(source: string, changes: Partial<GuardrailSettings> = {}) {
  const project = createFolder({ 'guardrail.ts': source })
  const folder = createFolder({})
  const guardrail: GuardrailSettings = { name: 'custom', use: join(project, 'guardrail.ts'), hooks: ['stop'], maxBlocks: 3, options: {}, ...changes }
  await GuardrailEngine.start(folder, { project, canAskForHelp: false, tools: {}, guardrails: [guardrail] })
  return { project, folder, engine: await GuardrailEngine.load(folder) }
}

const ALWAYS_BLOCKS = `export default () => ({ verdict: 'block', reason: 'not good' })`

// G1
test('an allowed stop lets the agent finish', async () => {
  const { engine, folder } = await startEngine(`export default () => ({ verdict: 'allow' })`)
  assert.deepEqual(await engine.stop('s'), { action: 'finish' })
  assert.deepEqual(readOutcome(folder), { checked: true, failures: [], counts: { custom: { allow: 1, block: 0 } } })
})

// G1, G2
test('a blocked stop sends the reason to the agent', async () => {
  const { engine } = await startEngine(ALWAYS_BLOCKS)
  assert.deepEqual(await engine.stop('s'), { action: 'continue', message: 'Guardrail "custom": not good' })
})

// G3
for (const [name, source] of Object.entries({
  'throws an error': `export default () => { throw new Error('broken') }`,
  'returns nothing': `export default () => {}`,
  'returns an unknown verdict': `export default () => ({ verdict: 'ok' })`,
})) {
  test(`a guardrail that ${name} blocks`, async () => {
    const { engine } = await startEngine(source)
    assert.equal((await engine.stop('s')).action, 'continue')
  })
}

// G4: the agent gets max_blocks attempts to correct the work, then it writes one report, then the session ends.
test('after max_blocks blocks the agent writes a report and the session ends as failed', async () => {
  const { engine, folder } = await startEngine(ALWAYS_BLOCKS, { maxBlocks: 2 })
  const messages = []
  for (let decision = await engine.stop('s'); decision.action === 'continue'; decision = await engine.stop('s')) messages.push(decision.message)
  assert.equal(messages.length, 3)
  assert.doesNotMatch(messages[1]!, /report/)
  assert.match(messages[2]!, /maximum number of attempts for: custom.*report/s)
  assert.deepEqual(readOutcome(folder).failures, [{ name: 'custom', reason: 'not good' }])
})

// G4: "consecutive"
test('an allowed stop resets the count of blocks', async () => {
  const { engine, project } = await startEngine(`import { existsSync } from 'node:fs'
export default (event, { project }) => existsSync(project + '/good') ? { verdict: 'allow' } : { verdict: 'block', reason: 'bad' }`, { maxBlocks: 1 })
  assert.equal((await engine.stop('s')).action, 'continue')
  writeFileSync(join(project, 'good'), '')
  assert.equal((await engine.stop('s')).action, 'finish')
  rmSync(join(project, 'good'))
  assert.deepEqual(await engine.stop('s'), { action: 'continue', message: 'Guardrail "custom": bad' })
})

test('a block on "start" stops the start with the reason', async () => {
  await assert.rejects(startEngine(ALWAYS_BLOCKS, { hooks: ['start', 'stop'] }), /Guardrail "custom": not good/)
})

// G5: OpenCode can load the plugin again during a session.
test('the state of a guardrail stays available when the engine loads again', async () => {
  const { engine, folder } = await startEngine(`export default (event, { state }) => {
  state.calls = (state.calls ?? 0) + 1
  return event.hook === 'start' ? { verdict: 'allow' } : { verdict: 'block', reason: 'call ' + state.calls }
}`, { hooks: ['start', 'stop'] })
  await engine.stop('s')
  const reloaded = await GuardrailEngine.load(folder)
  assert.deepEqual(await reloaded.stop('s'), { action: 'continue', message: 'Guardrail "custom": call 3' })
})

// G6
test('the agent gets the reasons of all guardrails in one message', async () => {
  const project = createFolder({ 'a.ts': `export default () => ({ verdict: 'block', reason: 'first' })`, 'b.ts': `export default () => ({ verdict: 'block', reason: 'second' })` })
  const folder = createFolder({})
  const settings = (name: string): GuardrailSettings => ({ name, use: join(project, `${name}.ts`), hooks: ['stop'], maxBlocks: 3, options: {} })
  await GuardrailEngine.start(folder, { project, canAskForHelp: false, tools: {}, guardrails: [settings('a'), settings('b')] })
  const decision = await (await GuardrailEngine.load(folder)).stop('s')
  assert.deepEqual(decision, { action: 'continue', message: 'Guardrail "a": first\n\nGuardrail "b": second' })
})

// G2
test('a tool guardrail runs only for the tools in its list', async () => {
  const { engine } = await startEngine(ALWAYS_BLOCKS, { hooks: ['before-tool'], onlyTools: ['shell'] })
  assert.equal((await engine.beforeTool('shell', {})).verdict, 'block')
  assert.equal((await engine.beforeTool('read', {})).verdict, 'allow')
  assert.equal((await engine.afterTool('shell', {})).verdict, 'allow')
})

const command = (options: Record<string, unknown>) => startEngine('', { name: 'check', use: 'command', options })

test('a command that fails blocks with the end of its output', async () => {
  const { engine } = await command({ run: 'echo "2 tests failed"; exit 3' })
  assert.deepEqual(await engine.stop('s'), { action: 'continue', message: 'Guardrail "check": "echo "2 tests failed"; exit 3" failed with exit code 3.\n2 tests failed' })
})

test('the fix command runs before the check', async () => {
  const { engine, project } = await command({ fix: 'echo fixed > result', run: 'grep fixed result' })
  assert.deepEqual(await engine.stop('s'), { action: 'finish' })
  assert.equal(readFileSync(join(project, 'result'), 'utf8'), 'fixed\n')
})

test('a command that is too slow is stopped and blocks', async () => {
  const { engine } = await command({ run: 'sleep 20 & sleep 20', timeout: 0.3 })
  const start = Date.now()
  const decision = await engine.stop('s')
  assert.match(decision.action === 'continue' ? decision.message : '', /did not finish before the time limit/)
  assert.ok(Date.now() - start < 5000)
})

test('a command gets the event on its input and the tools as names in braces', async () => {
  const project = createFolder({})
  const folder = createFolder({})
  await GuardrailEngine.start(folder, { project, canAskForHelp: false, tools: { reader: 'cat' }, guardrails: [{ name: 'input', use: 'command', hooks: ['before-tool'], maxBlocks: 3, options: { run: '{reader}; echo {other}; exit 1' } }] })
  const result = await (await GuardrailEngine.load(folder)).beforeTool('shell', { command: 'ls' })
  assert.match(result.verdict === 'block' ? result.reason : '', /\{"hook":"before-tool","tool":"shell","input":\{"command":"ls"\}\}\{other\}/)
})
