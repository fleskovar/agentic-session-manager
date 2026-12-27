import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { promisify } from 'node:util'
import { parse } from 'yaml'
import type { Conversation } from '../src/domain/conversation.ts'
import { ConversationIndex } from '../src/infrastructure/conversation-index.ts'
import { loadSessionType } from '../src/infrastructure/settings.ts'
import { createFolder, sessionFile } from './support.ts'

// Requirements C1 to C3 and C7 of docs/specification.md.

const MONDAY = new Date('2026-12-21T09:00:00.000Z')
const TUESDAY = new Date('2026-12-22T09:00:00.000Z')

function createIndex() {
  const project = createFolder({ [sessionFile('dev')]: 'model: a/b\nflavors: { python: {} }\n' })
  const folder = join(project, '.asm/conversations')
  const index = new ConversationIndex(project)
  return {
    project,
    folder,
    save: (conversations: Conversation[], start = MONDAY) => index.save(conversations, loadSessionType(project, 'dev+python'), start),
    entries: () => parse(readFileSync(join(folder, 'index.yml'), 'utf8')) as Record<string, unknown>[],
    documents: (id: string) => parse(readFileSync(join(folder, `${id}.yml`), 'utf8')) as unknown,
  }
}

const conversation = (id: string, changes: Partial<Conversation> = {}): Conversation => ({ id, title: `Title of ${id}`, synopsis: `Synopsis of ${id}`, documents: { read: [], changed: [] }, ...changes })

test('C1: an entry has the id, the title, the synopsis, the session type and the start time', async () => {
  const { save, entries } = createIndex()
  await save([conversation('ses_1')])
  assert.deepEqual(entries(), [{ id: 'ses_1', title: 'Title of ses_1', synopsis: 'Synopsis of ses_1', session_type: 'dev+python', started: '2026-12-21T09:00:00.000Z' }])
})

test('C1: an entry without a synopsis has no key for it', async () => {
  const { save, entries } = createIndex()
  await save([conversation('ses_1', { title: undefined, synopsis: undefined })])
  assert.deepEqual(Object.keys(entries()[0] ?? {}), ['id', 'session_type', 'started'])
})

test('C7: an entry keeps the order of its issues, and a conversation that continues adds new ones', async () => {
  const { save, entries } = createIndex()
  await save([conversation('ses_1', { issues: ['T-9', 'T-1'] }), conversation('ses_2', { issues: [] })])
  await save([conversation('ses_1', { issues: ['T-1', 'T-5'] })], TUESDAY)
  assert.deepEqual(entries()[0]?.issues, ['T-9', 'T-1', 'T-5'])
  assert.equal('issues' in (entries()[1] ?? {}), false)
})

test('C2: the documents of a conversation are in the file with its id', async () => {
  const { save, documents } = createIndex()
  await save([conversation('ses_1', { documents: { read: ['b.txt', 'a.txt'], changed: ['c.txt'] } })])
  assert.deepEqual(documents('ses_1'), { read: ['a.txt', 'b.txt'], changed: ['c.txt'] })
})

test('C1: the newest conversation comes first', async () => {
  const { save, entries } = createIndex()
  await save([conversation('ses_1')])
  await save([conversation('ses_2')], TUESDAY)
  assert.deepEqual(entries().map(({ id }) => id), ['ses_2', 'ses_1'])
})

test('C3: a conversation that continues keeps one entry, its start time and its earlier documents', async () => {
  const { save, entries, documents } = createIndex()
  await save([conversation('ses_1', { documents: { read: ['a.txt'], changed: ['b.txt'] } })])
  await save([conversation('ses_1', { title: 'New title', synopsis: undefined, documents: { read: ['c.txt', 'a.txt'], changed: [] } })], TUESDAY)
  assert.deepEqual(entries(), [{ id: 'ses_1', title: 'New title', synopsis: 'Synopsis of ses_1', session_type: 'dev+python', started: '2026-12-21T09:00:00.000Z' }])
  assert.deepEqual(documents('ses_1'), { read: ['a.txt', 'c.txt'], changed: ['b.txt'] })
})

test('a session without a conversation creates no folder', async () => {
  const { save, folder } = createIndex()
  await save([])
  assert.equal(existsSync(folder), false)
})

test('an index that is not valid stops the save, and the file does not change', async () => {
  const { save, folder } = createIndex()
  mkdirSync(folder)
  writeFileSync(join(folder, 'index.yml'), 'text of a person')
  await assert.rejects(save([conversation('ses_1')]), /index\.yml is not valid/)
  assert.equal(readFileSync(join(folder, 'index.yml'), 'utf8'), 'text of a person')
})

test('C3: sessions that end at the same time all get an entry', async () => {
  const { project, entries } = createIndex()
  const script = `
    import { ConversationIndex } from ${JSON.stringify(join(import.meta.dirname, '../src/infrastructure/conversation-index.ts'))}
    import { loadSessionType } from ${JSON.stringify(join(import.meta.dirname, '../src/infrastructure/settings.ts'))}
    const [project, id] = process.argv.slice(1)
    await new ConversationIndex(project).save([{ id, documents: { read: [], changed: [] } }], loadSessionType(project, 'dev'), new Date())`
  const ids = Array.from({ length: 12 }, (_, number) => `ses_${number}`)
  await Promise.all(ids.map((id) => promisify(execFile)(process.execPath, ['--input-type=module', '-e', script, project, id])))
  assert.deepEqual(entries().map(({ id }) => id).sort(), ids.sort())
})

test('the lock of a dead process does not stop a save', async () => {
  const { save, folder, entries } = createIndex()
  const lock = join(folder, 'index.lock')
  mkdirSync(lock, { recursive: true })
  const longAgo = new Date(Date.now() - 60_000)
  utimesSync(lock, longAgo, longAgo)
  await save([conversation('ses_1')])
  assert.equal(entries().length, 1)
  assert.equal(existsSync(lock), false)
})
