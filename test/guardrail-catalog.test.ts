import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, describe, test } from 'node:test'
import { GuardrailCatalog } from '../src/infrastructure/guardrails/guardrail-catalog.ts'
import { loadSessionType } from '../src/infrastructure/settings.ts'
import { startFakeModel, type FakeModel } from './fake-model.ts'
import { createSessionProject } from './session-project.ts'
import { createFolder, sessionFile } from './support.ts'

const guardrailFile = (name: string) => `.asm/guardrails/${name}/guardrail.yml`
const TESTS = 'description: The tests pass\nuse: command\nmax_blocks: 1\noptions: { run: npm test, timeout: 60 }\n'

/** The guardrails of the session type "dev" with this list, as the tool loads them. */
function load(guardrails: string, files: Record<string, string> = {}, sessionType = 'dev', more = '') {
  const project = createFolder({ [sessionFile('dev')]: `model: a/b\nguardrails: ${guardrails}\n${more}`, [guardrailFile('tests')]: TESTS, ...files })
  return new GuardrailCatalog(project).load(loadSessionType(project, sessionType).guardrails)
}

describe('guardrail options in a session type', () => {
  test('one check can have several entries, each with its name and its options', () => {
    const entries = load('[{ use: command, name: web, options: { run: npm test } }, { use: command, name: api, options: { run: pytest } }]')
    assert.deepEqual(entries.map(({ name, use, options }) => ({ name, use, options })), [
      { name: 'web', use: 'command', options: { run: 'npm test' } },
      { name: 'api', use: 'command', options: { run: 'pytest' } },
    ])
  })

  test('an entry replaces only the options that it names, and the other keys of the file stay', () => {
    const [tests, slow] = load('[tests, { use: tests, name: slow, options: { timeout: 900 } }]')
    assert.deepEqual(tests?.options, { run: 'npm test', timeout: 60 })
    assert.deepEqual(slow && { ...slow, dependencies: undefined }, {
      name: 'slow', description: 'The tests pass', use: 'command', hooks: ['stop'], onlyTools: undefined, maxBlocks: 1, options: { run: 'npm test', timeout: 900 }, dependencies: undefined,
    })
  })

  // G12
  test('the priority comes from guardrail.yml, and an entry replaces it', () => {
    const files = { [guardrailFile('close')]: 'use: command\npriority: 10\noptions: { run: x }\n' }
    const priorities = load('[close, { use: close, name: early, priority: -5 }, { use: tests, name: late, priority: 7 }, tests]', files).map(({ priority }) => priority)
    assert.deepEqual(priorities, [10, -5, 7, undefined])
  })

  // G12
  test('a wrong priority stops the start, and protected-files accepts none', () => {
    assert.throws(() => load('[{ use: tests, priority: first }]'), /dev\.session\.yml[^]*guardrails\.0.*priority/)
    assert.throws(() => load('[{ use: tests, priority: 1.5 }]'), /dev\.session\.yml[^]*guardrails\.0.*priority/)
    const expected = /"keep".*protected-files.*always runs first.*"priority"/
    assert.throws(() => load('[{ use: protected-files, name: keep, priority: 5, options: { files: [a] } }]'), expected)
    assert.throws(() => load('[keep]', { [guardrailFile('keep')]: 'use: protected-files\npriority: 5\noptions: { files: [a] }\n' }), expected)
  })

  test('a built-in check needs no folder, and a folder with its name has priority', () => {
    const [builtIn] = load('[cdec]')
    assert.deepEqual([builtIn?.name, builtIn?.options, builtIn?.hooks], ['cdec', {}, ['start', 'stop']])
    assert.match(builtIn?.description ?? '', /architecture rules/)
    const [own] = load('[{ use: cdec }]', { [guardrailFile('cdec')]: 'use: cdec\noptions: { rules: [layers] }\n' })
    assert.deepEqual([own?.name, own?.options], ['cdec', { rules: ['layers'] }])
  })

  test('a TypeScript guardrail gets the options of its entry', () => {
    const files = { [guardrailFile('size')]: 'use: ./guardrail.ts\noptions: { lines: 100, folder: src }\n', '.asm/guardrails/size/guardrail.ts': '' }
    assert.deepEqual(load('[{ use: size, options: { lines: 200 } }]', files)[0]?.options, { lines: 200, folder: 'src' })
  })

  test('two equal entries are one guardrail, and two different entries with one name stop the start', () => {
    const flavor = (options: string) => `flavors: { web: { guardrails: [{ use: tests, options: ${options} }] } }\n`
    assert.equal(load('[{ use: tests, options: { timeout: 9 } }]', {}, 'dev+web', flavor('{ timeout: 9 }')).length, 1)
    assert.throws(() => load('[tests]', {}, 'dev+web', flavor('{ timeout: 9 }')), /"tests".*own "name"/)
  })

  test('a mistake in an entry stops the start, and the message names it', () => {
    assert.throws(() => load('[{ use: tests, name: slow, options: { tiemout: 9 } }]'), /"slow"[^]*tiemout/)
    assert.throws(() => load('[{ use: command, name: web }]'), /"web"[^]*run/)
    assert.throws(() => load('[{ use: absent }]'), /"absent" is not a guardrail\. Available: tests\. Built-in checks: command, /)
    assert.throws(() => load('[{ use: tests, optoins: {} }]'), /dev\.session\.yml[^]*guardrails\.0.*optoins/)
    assert.throws(() => load('[{ use: tests, name: ../x }]'), /dev\.session\.yml[^]*guardrails\.0.*only letters/)
    assert.throws(() => load('[7]'), /dev\.session\.yml[^]*guardrails\.0.*"use"/)
  })

  test('the name of the earlier check stops the start, and the message gives the new names', () => {
    const expected = /python-tests[^]*csharp-tests[^]*language/
    assert.throws(() => load('[{ use: progressive-tests, options: { language: python } }]'), expected)
    assert.throws(() => load('[old]', { [guardrailFile('old')]: 'use: progressive-tests\noptions: { language: python }\n' }), expected)
  })

  test('the changes for one session select an entry by its name', () => {
    const entries = [{ use: 'command', name: 'web', options: { run: 'a' } }, { use: 'command', name: 'api', options: { run: 'b' } }, 'lint']
    assert.deepEqual(GuardrailCatalog.select(entries, { enable: ['api', 'extra'], disable: ['web'] }), [entries[1], 'lint', 'extra'])
    assert.throws(() => GuardrailCatalog.select(entries, { enable: [], disable: ['command'] }), /"command" is not a guardrail of this session\. Available: web, api, lint/)
  })

  test('the full list has the entries of all session types and flavors, for the packages', () => {
    const project = createFolder({
      [sessionFile('dev')]: 'model: a/b\nflavors: { web: { guardrails: [{ use: command, name: web, options: { run: x } }] } }\n',
      [sessionFile('other')]: 'model: a/b\nguardrails: [{ use: command, name: api, options: { run: y } }]\n',
      [guardrailFile('tests')]: TESTS,
    })
    assert.deepEqual(new GuardrailCatalog(project).loadAll().map(({ name }) => name), ['tests', 'web', 'api'])
  })

  describe('with the command', () => {
    let model: FakeModel
    before(async () => { model = await startFakeModel() })
    after(() => model.close())

    const settings = `guardrails:
  - { use: command, name: web, options: { run: "echo web >> ran.txt; exit 1" } }
  - { use: command, name: api, options: { run: "echo api >> ran.txt" } }
`

    test('a session runs each entry, and a flag stops only one', async () => {
      const { project, run, agent } = createSessionProject(model, { settings })
      const listed = await agent('session', 'guardrails', 'dev')
      assert.match(listed.stdout, /^web +stop +Runs a command.*\napi +stop +Runs a command/)
      const failed = await run('prompt-entries')
      assert.equal(failed.code, 1)
      assert.match(failed.stderr, /"web" failed/)
      assert.doesNotMatch(failed.stderr, /"api" failed/)
      assert.match(readFileSync(join(project, 'ran.txt'), 'utf8'), /^web\napi\n/)
      const passed = await run('prompt-one-entry', '--guardrails-disable', 'web')
      assert.equal(passed.code, 0, passed.stderr)
      assert.ok(existsSync(join(project, 'ran.txt')))
    })
  })
})
