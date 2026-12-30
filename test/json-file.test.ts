import assert from 'node:assert/strict'
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, rmdirSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { FileLock } from '../src/infrastructure/file-lock.ts'
import { JsonFile } from '../src/infrastructure/json-file.ts'
import { createFolder } from './support.ts'

// Requirements H11, H12, H14 and H16 of docs/specification.md.

function createFile(content?: unknown) {
  const path = join(createFolder(content === undefined ? {} : { 'settings.json': JSON.stringify(content) }), 'settings.json')
  const file = new JsonFile(path)
  const read = () => JSON.parse(readFileSync(path, 'utf8')) as unknown
  const write = (value: unknown) => writeFileSync(path, JSON.stringify(value))
  return { path, file, read, write }
}

describe('JsonFile', () => {
  const cases = [
    { name: 'a new key', before: { a: 1 }, path: ['b'], value: 2, isListEntry: false, after: { a: 1, b: 2 } },
    { name: 'a new value for a key', before: { env: { X: 'old' } }, path: ['env', 'X'], value: 'new', isListEntry: false, after: { env: { X: 'new' } } },
    { name: 'a key in an empty object', before: { env: {} }, path: ['env', 'X'], value: 'new', isListEntry: false, after: { env: { X: 'new' } } },
    { name: 'a key in a new object', before: { a: 1 }, path: ['env', 'X'], value: 'new', isListEntry: false, after: { a: 1, env: { X: 'new' } } },
    { name: 'an entry of a list', before: { list: ['a'] }, path: ['list'], value: 'b', isListEntry: true, after: { list: ['a', 'b'] } },
    { name: 'an entry of an empty list', before: { list: [] }, path: ['list'], value: 'b', isListEntry: true, after: { list: ['b'] } },
    { name: 'an entry of a new list', before: {}, path: ['hooks', 'Stop'], value: { x: 1 }, isListEntry: true, after: { hooks: { Stop: [{ x: 1 }] } } },
  ]
  for (const { name, before, path, value, isListEntry, after } of cases) {
    test(`H11: apply writes ${name}, and undo puts the earlier content back`, async () => {
      const { file, read } = createFile({ ...before, other: true })
      const edit = file.edit(path, value, isListEntry)
      await file.apply([edit])
      assert.deepEqual(read(), { ...after, other: true })
      assert.deepEqual(await file.undo([edit]), [])
      assert.deepEqual(read(), { ...before, other: true })
    })
  }

  test('H11: undo keeps the values that a person or a program added after apply', async () => {
    const { file, read, write } = createFile({ list: ['a'] })
    const edits = [file.edit(['list'], 'b', true), file.edit(['permissions', 'x'], 1, false)]
    await file.apply(edits)
    write({ list: ['a', 'b', 'c'], permissions: { x: 1, allow: ['Bash(ls)'] } })
    assert.deepEqual(await file.undo(edits), [])
    assert.deepEqual(read(), { list: ['a', 'c'], permissions: { allow: ['Bash(ls)'] } })
  })

  test('H12: undo keeps a value that a person changed, and names it', async () => {
    const { file, read, write } = createFile({ env: { X: 'old' } })
    const edit = file.edit(['env', 'X'], 'new', false)
    await file.apply([edit])
    write({ env: { X: 'mine' } })
    assert.deepEqual((await file.undo([edit])).map(({ path }) => path), [['env', 'X']])
    assert.deepEqual(read(), { env: { X: 'mine' } })
  })

  test('H15: undo of an edit that nobody wrote changes nothing', async () => {
    const { file, read } = createFile({ env: { X: 'old' }, list: ['a'] })
    assert.deepEqual(await file.undo([file.edit(['env', 'X'], 'new', false), file.edit(['list'], 'b', true), file.edit(['y'], 1, false)]), [])
    assert.deepEqual(read(), { env: { X: 'old' }, list: ['a'] })
  })

  test('H11: a file that did not exist is absent again after undo', async () => {
    const { file, path } = createFile()
    const edit = file.edit(['env', 'X'], 'new', false)
    await file.apply([edit])
    assert.ok(existsSync(path))
    await file.undo([edit])
    assert.ok(!existsSync(path))
  })

  test('H14: a file that is not valid JSON gives an error with its path, and it stays the same', async () => {
    const { file, path } = createFile()
    for (const text of ['{ "a": ', '[1]']) {
      writeFileSync(path, text)
      assert.throws(() => file.edit(['a'], 1, false), (error: Error) => error.message.includes(path))
      assert.equal(readFileSync(path, 'utf8'), text)
    }
  })

  test('H16: a new version of the file keeps its permissions, and a link stays a link', async () => {
    const { path } = createFile({ a: 1 })
    chmodSync(path, 0o600)
    const link = join(createFolder({}), 'link.json')
    symlinkSync(path, link)
    const file = new JsonFile(link)
    await file.apply([file.edit(['b'], 2, false)])
    assert.ok(lstatSync(link).isSymbolicLink())
    assert.equal(statSync(path).mode & 0o777, 0o600)
    assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), { a: 1, b: 2 })
  })

  test('H16: apply waits for the lock of a different program, and keeps the change of that program', async () => {
    const { path, read, write } = createFile({ a: 1 })
    const file = new JsonFile(path, new FileLock(`${path}.lock`))
    const edit = file.edit(['c'], 3, false)
    mkdirSync(`${path}.lock`)
    const applied = file.apply([edit])
    await sleep(250)
    assert.deepEqual(read(), { a: 1 })
    write({ a: 1, b: 2 })
    rmdirSync(`${path}.lock`)
    await applied
    assert.deepEqual(read(), { a: 1, b: 2, c: 3 })
    assert.ok(!existsSync(`${path}.lock`))
  })

  test('H14: a value that is not an object, on the path of an edit, gives an error and is not replaced', () => {
    const { file } = createFile({ permissions: 'mine' })
    assert.throws(() => file.edit(['permissions', 'additionalDirectories'], '/x', true), /"permissions" must be an object/)
  })

  test('H16: apply with a lock creates the folder of the file', async () => {
    const path = join(createFolder({}), 'new/state.json')
    const file = new JsonFile(path, new FileLock(`${path}.lock`))
    await file.apply([file.edit(['a'], 1, false)])
    assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), { a: 1 })
  })
})
