import assert from 'node:assert/strict'
import { join } from 'node:path'
import { test } from 'node:test'
import { applyOverrides, loadSessionType } from '../src/infrastructure/settings.ts'
import { createFolder, runAgent, sessionFile } from './support.ts'

const MODEL = 'model: anthropic/claude-sonnet-5-6\n'

// S1
test('session list prints each name and description', async () => {
  const project = createFolder({
    [sessionFile('reviewer')]: `description: Reviews code\n${MODEL}`,
    [sessionFile('developer')]: `description: Writes code\n${MODEL}`,
  })
  const result = await runAgent(project, ['session', 'list'])
  assert.equal(result.code, 0, result.stderr)
  assert.equal(result.stdout, 'developer  Writes code\nreviewer   Reviews code\n')
})

// S1
test('session list finds the sessions from a subfolder of the project', async () => {
  const project = createFolder({ [sessionFile('reviewer')]: `description: Reviews code\n${MODEL}`, 'src/deep/a.txt': '' })
  const result = await runAgent(join(project, 'src/deep'), ['session', 'list'])
  assert.equal(result.stdout, 'reviewer  Reviews code\n', result.stderr)
})

// S7
test('an unknown key stops the start and names the file and the key', async () => {
  const project = createFolder({ [sessionFile('reviewer')]: `${MODEL}modle: typo\n` })
  const result = await runAgent(project, ['session', 'new', 'reviewer', '--prompt', 'hi'])
  assert.equal(result.code, 1)
  assert.match(result.stderr, /reviewer\/session\.yml/)
  assert.match(result.stderr, /modle/)
})

// S7
test('an invalid value names the key and the valid values', async () => {
  const project = createFolder({ [sessionFile('reviewer')]: `${MODEL}project_assets: some\n` })
  const result = await runAgent(project, ['session', 'new', 'reviewer', '--prompt', 'hi'])
  assert.equal(result.code, 1)
  assert.match(result.stderr, /project_assets.*none.*instructions.*all/s)
})

// S7
test('an unknown session name lists the available names', async () => {
  const project = createFolder({ [sessionFile('reviewer')]: MODEL })
  const result = await runAgent(project, ['session', 'new', 'reviwer', '--prompt', 'hi'])
  assert.equal(result.code, 1)
  assert.match(result.stderr, /reviwer.*reviewer/s)
})

// S7: a session name is a folder name. It must not reach files outside session_types.
test('a session name cannot leave the session_types folder', async () => {
  const project = createFolder({ [sessionFile('reviewer')]: MODEL, '.agent_sessions/outside/session.yml': MODEL })
  const result = await runAgent(project, ['session', 'new', '../outside', '--prompt', 'hi'])
  assert.equal(result.code, 1)
  assert.match(result.stderr, /reviewer/)
})

// S7
test('a model without a provider is invalid', () => {
  const project = createFolder({ [sessionFile('reviewer')]: 'model: claude\n' })
  assert.throws(() => loadSessionType(project, 'reviewer'), /model.*provider\/model/s)
})

// S9
test('an overrides file changes only the keys that it contains', () => {
  const project = createFolder({
    [sessionFile('reviewer')]: `description: Reviews code\n${MODEL}effort: high\n`,
    'low.yml': 'effort: low\n',
  })
  const original = loadSessionType(project, 'reviewer')
  const changed = applyOverrides(original, join(project, 'low.yml'))
  assert.deepEqual(changed, { ...original, effort: 'low' })
})

// S7, S9
test('an unknown key in an overrides file names that file', () => {
  const project = createFolder({ [sessionFile('reviewer')]: MODEL, 'bad.yml': 'efort: low\n' })
  assert.throws(() => applyOverrides(loadSessionType(project, 'reviewer'), join(project, 'bad.yml')), /bad\.yml.*efort/s)
})
