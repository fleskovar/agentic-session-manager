import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { GuardrailEngine } from '../src/application/guardrail-engine.ts'
import { isBlocked } from '../src/domain/guardrail.ts'
import { createFolder } from './support.ts'

async function protect(files: string[], options: Record<string, unknown> = {}) {
  const project = createFolder({ 'tests/a.test.ts': 'original', 'tests/deep/b.test.ts': 'deep', 'src/a.ts': 'code', 'node_modules/x/tests/c.test.ts': 'library' })
  const folder = createFolder({})
  await GuardrailEngine.start(folder, { project, canAskForHelp: false, tools: {}, guardrails: [{ name: 'protected', use: 'protected-files', hooks: ['start', 'after-tool', 'stop'], maxBlocks: 3, options: { files, ...options } }] })
  return { engine: await GuardrailEngine.load(folder), file: (path: string) => join(project, path) }
}

const content = (path: string) => readFileSync(path, 'utf8')

test('a changed file and a deleted file get their first content again, and the agent gets their names', async () => {
  const { engine, file } = await protect(['tests/**'])
  writeFileSync(file('tests/a.test.ts'), 'modified')
  rmSync(file('tests/deep'), { recursive: true })
  const result = await engine.afterTool('shell', {})
  assert.match(isBlocked(result) ? result.reason : '', /- tests\/a\.test\.ts\n- tests\/deep\/b\.test\.ts/)
  assert.equal(content(file('tests/a.test.ts')), 'original')
  assert.equal(content(file('tests/deep/b.test.ts')), 'deep')
})

test('other files can change', async () => {
  const { engine, file } = await protect(['tests/**'])
  writeFileSync(file('src/a.ts'), 'new code')
  assert.equal((await engine.afterTool('edit', {})).verdict, 'allow')
  assert.equal(content(file('src/a.ts')), 'new code')
})

test('a change that is found when the agent stops blocks the stop', async () => {
  const { engine, file } = await protect(['tests/**'])
  writeFileSync(file('tests/a.test.ts'), 'modified')
  assert.equal((await engine.stop('s')).verdict, 'block')
  assert.equal(content(file('tests/a.test.ts')), 'original')
  assert.deepEqual(await engine.stop('s'), { verdict: 'allow' })
})

test('a file that becomes a link, a folder or executable is restored', async () => {
  const { engine, file } = await protect(['tests/**'])
  const path = file('tests/a.test.ts')
  const { mode } = statSync(path)
  const changes = [
    () => { rmSync(path); writeFileSync(file('copy'), 'original'); symlinkSync(file('copy'), path) },
    () => { rmSync(path); mkdirSync(path) },
    () => chmodSync(path, 0o755),
  ]
  for (const change of changes) {
    change()
    assert.equal((await engine.afterTool('shell', {})).verdict, 'block')
    assert.equal(content(path), 'original')
    assert.equal(statSync(path).mode, mode)
  }
})

test('new files are permitted by default, and "new_files: delete" deletes them', async () => {
  for (const [options, remains] of [[{}, true], [{ new_files: 'delete' }, false]] as const) {
    const { engine, file } = await protect(['tests/**'], options)
    writeFileSync(file('tests/new.test.ts'), 'new')
    assert.equal((await engine.afterTool('write', {})).verdict, remains ? 'allow' : 'block')
    assert.equal(existsSync(file('tests/new.test.ts')), remains)
  }
})

test('C4: an index that a different session writes is not a change, also with a pattern that contains its folder', async () => {
  const { engine, file } = await protect(['.asm/**'], { new_files: 'delete' })
  mkdirSync(file('.asm/conversations'), { recursive: true })
  writeFileSync(file('.asm/conversations/index.yml'), 'index')
  writeFileSync(file('.asm/new.yml'), 'rule')
  const result = await engine.afterTool('shell', {})
  assert.match(isBlocked(result) ? result.reason : '', /- \.asm\/new\.yml\n(?!- )/)
  assert.equal(existsSync(file('.asm/new.yml')), false)
  assert.equal(content(file('.asm/conversations/index.yml')), 'index')
})
