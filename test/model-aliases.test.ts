import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, describe, test } from 'node:test'
import { applyOverrides, loadSessionType } from '../src/infrastructure/settings.ts'
import { SquadFile } from '../src/infrastructure/tickets/squad-file.ts'
import { loadWorker } from '../src/infrastructure/tickets/worker-file.ts'
import { startFakeModel, type FakeModel } from './fake-model.ts'
import { initBoard, NO_LPM } from './lpm-board.ts'
import { createSessionProject } from './session-project.ts'
import { createFolder, sessionFile } from './support.ts'

// Requirements M1 to M4 of docs/specification.md.

const MODELS = '.asm/models.yml'
const ALIASES = `smart: claude-agent/opus#high
cheap: opencode/flash
search: opencode/ember#max
`

function createProject(session: string, files: Record<string, string> = {}): string {
  return createFolder({ [sessionFile('dev')]: `${session}\n`, [MODELS]: ALIASES, ...files })
}

function modelOf({ model, effort }: { model?: string; effort?: string }): string {
  return `${model}#${effort}`
}

describe('synopsis_model in config.yml', () => {
  const load = (config: string) => loadSessionType(createProject('model: a/b', { '.asm/config.yml': config }), 'dev')

  // C6
  test('is an alias or a model, and each session type gets the model', () => {
    assert.equal(load('synopsis_model: search').synopsisModel, 'opencode/ember#max')
    assert.equal(load('synopsis_model: other/small').synopsisModel, 'other/small')
    assert.equal(load('tools: {}').synopsisModel, undefined)
  })

  // C6
  test('with an unknown alias names the file, the key and the available aliases', () => {
    assert.throws(() => load('synopsis_model: serch'), /config\.yml.*\n.*synopsis_model: "serch".*smart, cheap, search/)
  })
})

// M14
test('approval_model in config.yml is an alias or a model', () => {
  const load = (config: string) => loadSessionType(createProject('model: a/b', { '.asm/config.yml': config }), 'dev').approvalModel
  assert.equal(load('approval_model: search'), 'opencode/ember#max')
  assert.equal(load('approval_model: other/small\nsynopsis_model: search'), 'other/small')
  assert.equal(load('tools: {}'), undefined)
  assert.throws(() => load('approval_model: serch'), /config\.yml.*\n.*approval_model: "serch".*smart, cheap, search/)
})

describe('an alias in a session type', () => {
  const load = (session: string) => loadSessionType(createProject(session), 'dev')

  // M1, M2
  for (const [session, expected] of [
    ['model: smart', 'claude-agent/opus#high'],
    ['model: smart\neffort: max', 'claude-agent/opus#max'],
    ['model: cheap', 'opencode/flash#undefined'],
    ['model: cheap\neffort: low', 'opencode/flash#low'],
    ['model: other/smart', 'other/smart#undefined'],
  ] as const) {
    test(`${JSON.stringify(session)} uses ${expected}`, () => {
      assert.equal(modelOf(load(session)), expected)
    })
  }

  // M1
  test('a sub-agent gets the model and the effort of the alias, and keeps its other settings', () => {
    const { opencode } = load('model: smart\nopencode: { share: x, agents: { explore: { model: search, description: Finds }, plain: { description: P }, real: { model: a/b#low } } }')
    assert.deepEqual(opencode, {
      share: 'x',
      agents: { explore: { model: 'opencode/ember#max', description: 'Finds' }, plain: { description: 'P' }, real: { model: 'a/b#low' } },
    })
  })

  // M3
  test('an unknown alias names the file, the key and the available aliases', () => {
    assert.throws(() => load('model: smrt'), /dev\.session\.yml.*\n.*model: "smrt".*smart, cheap, search/)
    assert.throws(() => load('model: smart\nopencode: { agents: { explore: { model: serch } } }'), /dev\.session\.yml.*\n.*opencode\.agents\.explore\.model: "serch"/)
    assert.throws(() => load('model: constructor'), /"constructor"/)
  })

  // M4
  for (const [name, content, problem] of [
    ['a model without a provider', 'smart: opus', /models\.yml.*\n.*smart: .*provider\/model/],
    ['a different alias', 'smart: a/b\nbest: smart', /models\.yml.*\n.*best: .*provider\/model/],
    ['a name with a slash', 'my/smart: a/b', /models\.yml.*\n.*my\/smart: .*letters/],
  ] as const) {
    test(`models.yml cannot have ${name}`, () => {
      const project = createProject('model: a/b', { [MODELS]: content })
      assert.throws(() => loadSessionType(project, 'dev'), problem)
    })
  }

  test('an empty models.yml has no effect on a session type without an alias', () => {
    assert.equal(loadSessionType(createProject('model: a/b', { [MODELS]: '# later\n' }), 'dev').model, 'a/b')
  })
})

// M1, M2: a layer that names an alias also replaces the effort of the layer below it.
describe('an alias in the other files', () => {
  const session = 'model: opencode/flash\neffort: max'
  const provider = 'provider: { command: [x] }'

  test('in an overrides file', () => {
    const project = createProject(session, { 'smart.yml': 'model: smart', 'cheap.yml': 'model: cheap', 'apm.yml': 'apm: []', 'bad.yml': 'model: smrt' })
    const change = (file: string) => applyOverrides(loadSessionType(project, 'dev'), join(project, file))
    assert.equal(modelOf(change('smart.yml')), 'claude-agent/opus#high')
    assert.equal(modelOf(change('cheap.yml')), 'opencode/flash#max')
    assert.equal(modelOf(change('apm.yml')), 'opencode/flash#max')
    assert.throws(() => change('bad.yml'), /bad\.yml.*\n.*model: "smrt"/)
  })

  test('in a route of a worker file', () => {
    const worker = (model: string) => `session_type: dev\nidentity: bot\n${provider}\nroute: [{ when: { type: bug }, set: { model: ${model} } }, { when: { type: a }, set: { effort: low } }]\n`
    const project = createProject(session, { '.asm/workers/night.yml': worker('smart'), '.asm/workers/bad.yml': worker('smrt') })
    assert.deepEqual(loadWorker(project, 'night').route, [
      { when: { type: 'bug' }, set: { model: 'claude-agent/opus', effort: 'high' } },
      { when: { type: 'a' }, set: { effort: 'low' } },
    ])
    assert.throws(() => loadWorker(project, 'bad'), /bad\.yml.*\n.*model: "smrt"/)
  })

  test('in a route of a squad file, and an unknown alias stops before the board changes', { skip: NO_LPM }, () => {
    const squad = (model: string) => `agents: { ada: { session_type: dev, route: [{ when: { type: bug }, set: { model: ${model} } }] } }\n`
    const project = createProject(session, { '.asm/squads/good.squad.yml': squad('smart'), '.asm/squads/bad.squad.yml': squad('smrt') })
    initBoard(project)
    assert.deepEqual(new SquadFile(project, 'good', project).agent('ada').route[0]?.set, { model: 'claude-agent/opus', effort: 'high' })
    // The constructor does not write to the board.
    assert.throws(() => new SquadFile(project, 'bad', project), /bad\.squad\.yml.*\n.*model: "smrt"/)
  })
})

describe('a session with an alias', () => {
  let model: FakeModel
  before(async () => { model = await startFakeModel() })
  after(() => model.close())

  // M1
  test('one changed line in models.yml changes the model, and the statistics show both real models', async () => {
    const { project, agent, run, sentText } = createSessionProject(model, { modelName: 'main', settings: 'opencode_agents: { explore: { model: search } }\n', files: { [MODELS]: 'main: fake/fake#high\nsearch: other/cheap\n' } })
    const first = await run('DELEGATE explore task-alias')
    assert.equal(first.code, 0, first.stderr)
    assert.match(sentText('DELEGATE explore task-alias'), /effort_marker/)
    assert.equal(model.delegatedRequest('task-alias').model, 'cheap')

    writeFileSync(join(project, MODELS), 'main: fake/priced\nsearch: other/cheap\n')
    const second = await run('prompt-second')
    assert.equal(second.code, 0, second.stderr)
    assert.equal(JSON.parse(sentText('prompt-second')).model, 'priced')

    const { stdout } = await agent('stats')
    assert.match(stdout, /fake\/fake#high/)
    assert.match(stdout, /fake\/priced/)
  })
})
