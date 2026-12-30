import assert from 'node:assert/strict'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { GuardrailEngine, readOutcome } from '../src/application/guardrail-engine.ts'
import { isBlocked, type GuardrailSettings } from '../src/domain/guardrail.ts'
import { createFolder } from './support.ts'

/** A project with one TypeScript guardrail, and an engine that uses it. */
async function startEngine(source: string, changes: Partial<GuardrailSettings> = {}) {
  const project = createFolder({ 'guardrail.ts': source })
  const folder = createFolder({})
  const guardrail: GuardrailSettings = { name: 'custom', use: join(project, 'guardrail.ts'), hooks: ['stop'], maxBlocks: 3, options: {}, ...changes }
  await GuardrailEngine.start(folder, { project, tools: {}, guardrails: [guardrail] })
  return { project, folder, engine: await GuardrailEngine.load(folder) }
}

const ALWAYS_BLOCKS = `export default () => ({ verdict: 'block', reason: 'not good' })`

// G1
test('an allowed stop lets the agent finish', async () => {
  const { engine, folder } = await startEngine(`export default () => ({ verdict: 'allow' })`)
  assert.deepEqual(await engine.stop('s'), { verdict: 'allow' })
  assert.deepEqual(readOutcome(folder), { checked: true, failures: [], counts: { custom: { allow: 1, block: 0 } } })
})

// G1, G2
test('a blocked stop sends the reason to the agent', async () => {
  const { engine } = await startEngine(ALWAYS_BLOCKS)
  assert.deepEqual(await engine.stop('s'), { verdict: 'block', reason: 'Guardrail "custom": not good' })
})

// G3
for (const [name, source] of Object.entries({
  'throws an error': `export default () => { throw new Error('broken') }`,
  'returns nothing': `export default () => {}`,
  'returns an unknown verdict': `export default () => ({ verdict: 'ok' })`,
})) {
  test(`a guardrail that ${name} blocks`, async () => {
    const { engine } = await startEngine(source)
    assert.equal((await engine.stop('s')).verdict, 'block')
  })
}

// G4: the agent gets max_blocks attempts to correct the work, then it writes one report, then the session ends.
test('after max_blocks blocks the agent writes a report and the session ends as failed', async () => {
  const { engine, folder } = await startEngine(ALWAYS_BLOCKS, { maxBlocks: 2 })
  const messages = []
  for (let decision = await engine.stop('s'); isBlocked(decision); decision = await engine.stop('s')) messages.push(decision.reason)
  assert.equal(messages.length, 3)
  assert.doesNotMatch(messages[1]!, /report/)
  assert.match(messages[2]!, /maximum number of attempts for: custom.*report/s)
  assert.deepEqual(readOutcome(folder).failures, [{ name: 'custom', reason: 'not good' }])
})

// G4: "consecutive"
test('an allowed stop resets the count of blocks', async () => {
  const { engine, project } = await startEngine(`import { existsSync } from 'node:fs'
export default (event, { project }) => existsSync(project + '/good') ? { verdict: 'allow' } : { verdict: 'block', reason: 'bad' }`, { maxBlocks: 1 })
  assert.equal((await engine.stop('s')).verdict, 'block')
  writeFileSync(join(project, 'good'), '')
  assert.equal((await engine.stop('s')).verdict, 'allow')
  rmSync(join(project, 'good'))
  assert.deepEqual(await engine.stop('s'), { verdict: 'block', reason: 'Guardrail "custom": bad' })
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
  assert.deepEqual(await reloaded.stop('s'), { verdict: 'block', reason: 'Guardrail "custom": call 3' })
})

// G6
test('the agent gets the reasons of all guardrails in one message', async () => {
  const project = createFolder({ 'a.ts': `export default () => ({ verdict: 'block', reason: 'first' })`, 'b.ts': `export default () => ({ verdict: 'block', reason: 'second' })` })
  const folder = createFolder({})
  const settings = (name: string): GuardrailSettings => ({ name, use: join(project, `${name}.ts`), hooks: ['stop'], maxBlocks: 3, options: {} })
  await GuardrailEngine.start(folder, { project, tools: {}, guardrails: [settings('a'), settings('b')] })
  const decision = await (await GuardrailEngine.load(folder)).stop('s')
  assert.deepEqual(decision, { verdict: 'block', reason: 'Guardrail "a": first\n\nGuardrail "b": second' })
})

/** An engine with one guardrail for each entry. Each one writes its name to ran.txt, and blocks while the file <name>.bad exists. */
async function startOrdered(guardrails: Pick<GuardrailSettings, 'name' | 'priority' | 'maxBlocks'>[]) {
  const project = createFolder({})
  const folder = createFolder({})
  const settings = guardrails.map((guardrail): GuardrailSettings => ({ ...guardrail, use: 'command', hooks: ['stop'], options: { run: `echo ${guardrail.name} >> ran.txt; test ! -e ${guardrail.name}.bad` } }))
  await GuardrailEngine.start(folder, { project, tools: {}, guardrails: settings })
  const engine = await GuardrailEngine.load(folder)
  /** Stops the agent while these guardrails fail, and returns the guardrails that ran. */
  const stopWith = async (...failing: string[]) => {
    for (const { name } of guardrails) rmSync(join(project, `${name}.bad`), { force: true })
    for (const name of failing) writeFileSync(join(project, `${name}.bad`), '')
    writeFileSync(join(project, 'ran.txt'), '')
    const decision = await engine.stop('s')
    return { ran: readFileSync(join(project, 'ran.txt'), 'utf8').trim().split('\n'), reason: isBlocked(decision) ? decision.reason : undefined }
  }
  return { stopWith }
}

// G12
test('the guardrails of a hook run from the lowest priority to the highest, and equal priorities in the order of the list', async () => {
  const { stopWith } = await startOrdered([{ name: 'close', priority: 10, maxBlocks: 3 }, { name: 'tests', maxBlocks: 3 }, { name: 'lint', priority: 0, maxBlocks: 3 }, { name: 'format', priority: -1, maxBlocks: 3 }])
  assert.deepEqual(await stopWith(), { ran: ['format', 'tests', 'lint', 'close'], reason: undefined })
})

// G12
test('after a failure, the guardrails with the same priority run, and those with a higher priority do not', async () => {
  const { stopWith } = await startOrdered([{ name: 'close', priority: 10, maxBlocks: 3 }, { name: 'tests', maxBlocks: 3 }, { name: 'lint', maxBlocks: 3 }])
  const { ran, reason } = await stopWith('tests', 'close')
  assert.deepEqual(ran, ['tests', 'lint'])
  assert.match(reason ?? '', /"tests"/)
  assert.doesNotMatch(reason ?? '', /"close"/)
  assert.deepEqual((await stopWith()).ran, ['tests', 'lint', 'close'])
})

// G4, G12: without this rule, an agent that breaks one check while it corrects the other never reaches the limit.
test('a guardrail that did not run keeps its number of blocks', async () => {
  const { stopWith } = await startOrdered([{ name: 'tests', maxBlocks: 1 }, { name: 'close', priority: 1, maxBlocks: 1 }])
  assert.doesNotMatch((await stopWith('close')).reason ?? '', /maximum number/)
  assert.doesNotMatch((await stopWith('tests')).reason ?? '', /maximum number/)
  assert.match((await stopWith('close')).reason ?? '', /maximum number of attempts for: close/)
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
  assert.deepEqual(await engine.stop('s'), { verdict: 'block', reason: 'Guardrail "check": "echo "2 tests failed"; exit 3" failed with exit code 3.\n2 tests failed' })
})

test('the fix command runs before the check', async () => {
  const { engine, project } = await command({ fix: 'echo fixed > result', run: 'grep fixed result' })
  assert.deepEqual(await engine.stop('s'), { verdict: 'allow' })
  assert.equal(readFileSync(join(project, 'result'), 'utf8'), 'fixed\n')
})

test('a command that is too slow is stopped and blocks', async () => {
  const { engine } = await command({ run: 'sleep 20 & sleep 20', timeout: 0.3 })
  const start = Date.now()
  const decision = await engine.stop('s')
  assert.match(isBlocked(decision) ? decision.reason : '', /did not finish before the time limit/)
  assert.ok(Date.now() - start < 5000)
})

test('a command gets the event on its input and the tools as names in braces', async () => {
  const project = createFolder({})
  const folder = createFolder({})
  await GuardrailEngine.start(folder, { project, tools: { reader: 'cat' }, guardrails: [{ name: 'input', use: 'command', hooks: ['before-tool'], maxBlocks: 3, options: { run: '{reader}; echo {other}; exit 1' } }] })
  const result = await (await GuardrailEngine.load(folder)).beforeTool('shell', { command: 'ls' })
  assert.match(isBlocked(result) ? result.reason : '', /\{"hook":"before-tool","tool":"shell","input":\{"command":"ls"\}\}\{other\}/)
})

/** A new process for each call, as in Claude Code. */
const stopInNewProcess = async (folder: string) => GuardrailEngine.resume(folder).stop('s')

// H28: each hook of Claude Code is a new process.
test('the number of blocks and the last report stay available when the engine loads again', async () => {
  const { folder } = await startEngine(ALWAYS_BLOCKS, { maxBlocks: 2 })
  const reasons = []
  for (let decision = await stopInNewProcess(folder); isBlocked(decision); decision = await stopInNewProcess(folder)) {
    reasons.push(decision.reason)
    assert.deepEqual(GuardrailEngine.resume(folder).failures('s'), reasons.length === 3 ? [{ name: 'custom', reason: 'not good' }] : [])
  }
  assert.equal(reasons.length, 3)
  assert.match(reasons[2]!, /maximum number of attempts for: custom/)
  assert.deepEqual(GuardrailEngine.resume(folder).failures('s'), [])
})

test('restart gives the agent all attempts again, also when it did not write its report', async () => {
  const { folder } = await startEngine(ALWAYS_BLOCKS, { maxBlocks: 1 })
  await stopInNewProcess(folder)
  assert.match(JSON.stringify(await stopInNewProcess(folder)), /maximum number/)
  GuardrailEngine.resume(folder).restart('s')
  assert.doesNotMatch(JSON.stringify(await stopInNewProcess(folder)), /maximum number|allow/)
})

/** An engine with a time limit for each guardrail. */
async function startLimited(source: string, timeLimit: number) {
  const project = createFolder({ 'guardrail.ts': source })
  const folder = createFolder({})
  await GuardrailEngine.start(folder, { project, tools: {}, timeLimit, guardrails: [{ name: 'custom', use: join(project, 'guardrail.ts'), hooks: ['stop'], maxBlocks: 3, options: {} }] })
  return { project, engine: await GuardrailEngine.load(folder) }
}

// H31
test('a guardrail that gives no result in its time limit blocks, and the reason has the limit', async () => {
  const { engine } = await startLimited('export default () => new Promise(() => {})', 100)
  assert.deepEqual(await engine.stop('s'), { verdict: 'block', reason: 'Guardrail "custom": The guardrail gave no result in its time limit of 0.1 seconds.' })
})

// H31
test('the time limit also stops the commands of the guardrail', async () => {
  const { engine, project } = await startLimited(`export default async (event, { run }) => { await run('sleep 1; touch late'); return { verdict: 'allow' } }`, 200)
  assert.equal((await engine.stop('s')).verdict, 'block')
  await sleep(1300)
  assert.ok(!existsSync(join(project, 'late')))
})

// H31: a person can break the file during a session.
test('in a new process, a guardrail whose file has an error blocks with the error, and the others run', async () => {
  const project = createFolder({ 'broken.ts': 'export default (', 'good.ts': `export default () => ({ verdict: 'block', reason: 'it runs' })` })
  const folder = createFolder({})
  const settings = (name: string): GuardrailSettings => ({ name, use: join(project, `${name}.ts`), hooks: ['stop'], maxBlocks: 3, options: {} })
  await GuardrailEngine.start(folder, { project, tools: {}, guardrails: [settings('broken'), settings('good')] })
  assert.match(JSON.stringify(await GuardrailEngine.resume(folder).stop('s')), /"block".*broken.*The guardrail has an error.*good.*it runs/)
  await assert.rejects(GuardrailEngine.load(folder), /"broken" cannot start/)
})

test('requireFiles refuses a guardrail without a function before a session starts', async () => {
  const project = createFolder({ 'guardrail.ts': 'export const other = 1' })
  const guardrail: GuardrailSettings = { name: 'custom', use: join(project, 'guardrail.ts'), hooks: ['stop'], maxBlocks: 3, options: {} }
  await assert.rejects(GuardrailEngine.requireFiles([guardrail]), /"custom" cannot start: .*guardrail\.ts has no function as its default export/)
})
