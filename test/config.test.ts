import assert from 'node:assert/strict'
import { execSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, test } from 'node:test'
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
  assert.match(result.stderr, /reviewer\.session\.yml/)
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

// S7: a session name is a part of a file name. It must not reach files outside session_types.
test('a session name cannot leave the session_types folder', async () => {
  const project = createFolder({ [sessionFile('reviewer')]: MODEL, '.asm/outside.session.yml': MODEL })
  const result = await runAgent(project, ['session', 'new', '../outside', '--prompt', 'hi'])
  assert.equal(result.code, 1)
  assert.match(result.stderr, /reviewer/)
})

test('a session type in the old layout stops the command, and the message gives the command that moves it', async () => {
  const old = '.asm/session_types/old type/session.yml'
  const project = createFolder({ [sessionFile('reviewer')]: MODEL, [old]: MODEL })
  const result = await runAgent(project, ['session', 'list'])
  assert.equal(result.code, 1)
  const command = /^ *(mv .*)$/m.exec(result.stderr)?.[1]
  assert.ok(command, result.stderr)
  execSync(command, { cwd: tmpdir() })
  const { code, stdout, stderr } = await runAgent(project, ['session', 'list'])
  assert.equal(code, 0, stderr)
  assert.match(stdout, /^old type/m)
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

// S7: OpenCode ignores these values without a warning. The sub-agent then uses the model of the session.
test('a sub-agent model without a provider is invalid', () => {
  const project = createFolder({ [sessionFile('reviewer')]: `${MODEL}opencode: { agents: { explore: { model: haiku } } }\n` })
  assert.throws(() => loadSessionType(project, 'reviewer'), /opencode\.agents\.explore\.model.*provider\/model#effort/s)
})

// S7
test('a sub-agent model can have an effort', () => {
  const agents = { explore: { model: 'anthropic/claude-haiku-5-5#low', description: 'Finds code' } }
  const project = createFolder({ [sessionFile('reviewer')]: `${MODEL}opencode: ${JSON.stringify({ agents })}\n` })
  assert.deepEqual(loadSessionType(project, 'reviewer').opencode, { agents })
})

// S7
test('the agent keys of OpenCode 1 are invalid and name the new key', () => {
  const load = (opencode: string) => loadSessionType(createFolder({ [sessionFile('reviewer')]: `${MODEL}opencode: ${opencode}\n` }), 'reviewer')
  assert.throws(() => load('{ agent: { explore: {} } }'), /opencode\.agent: .*"agents"/)
  assert.throws(() => load('{ agents: { explore: { prompt: Search } } }'), /opencode\.agents\.explore\.prompt: .*"system"/)
})

test('A5: the autonomy of a session type is ask or auto, and the default is ask', () => {
  const load = (text: string) => loadSessionType(createFolder({ [sessionFile('reviewer')]: MODEL + text }), 'reviewer').autonomy
  assert.equal(load(''), 'ask')
  assert.equal(load('autonomy: auto\n'), 'auto')
  assert.throws(() => load('autonomy: high\n'), /autonomy.*"ask"\|"auto"/s)
})

test('M9: the default permission mode of a session type is allow_all, and an invalid value names the valid ones', () => {
  const load = (text: string) => loadSessionType(createFolder({ [sessionFile('reviewer')]: MODEL + text }), 'reviewer').permission_mode
  assert.equal(load(''), 'allow_all')
  assert.equal(load('permission_mode: plan\n'), 'plan')
  assert.throws(() => load('permission_mode: all\n'), /permission_mode.*"manual"\|"accept_edits"\|"plan"\|"auto"\|"allow_all"/s)
})

describe('flavors', () => {
  const FLAVORS = `description: Writes code
${MODEL}instructions: |
  BASE
apm: [./base, ./shared]
apm_commands: [tool apm install, shared]
mcp: [base-server]
permissions: [{ action: shell, resource: "git push *", effect: deny }]
setup: [base-setup]
guardrails: [tests]
flavors:
  python:
    instructions: |
      PYTHON
    apm: [./shared, ./python]
    apm_commands: [shared, python apm install]
    mcp: [python-server]
    permissions: [{ action: shell, resource: "git push origin", effect: allow }]
    setup: [python-setup]
    guardrails: [tests, lint]
  game-dev:
    description: Adds the guides for games
    instructions: GAME
    apm: [./game]
`
  const project = () => createFolder({ [sessionFile('developer')]: FLAVORS })

  test('a flavor adds its lists after those of the base, and a repeated package or guardrail counts one time', () => {
    const { name, model, instructions, apm, apm_commands, mcp, permissions, setup, guardrails } = loadSessionType(project(), 'developer+python')
    assert.deepEqual({ name, model, instructions, apm, apm_commands, mcp, permissions, setup, guardrails }, {
      name: 'developer',
      model: 'anthropic/claude-sonnet-5-6',
      instructions: 'BASE\n\nPYTHON\n',
      apm: ['./base', './shared', './python'],
      apm_commands: ['tool apm install', 'shared', 'python apm install'],
      mcp: ['base-server', 'python-server'],
      // The last rule that matches decides, so the rule of the flavor must be the last.
      permissions: [{ action: 'shell', resource: 'git push *', effect: 'deny' }, { action: 'shell', resource: 'git push origin', effect: 'allow' }],
      setup: ['base-setup', 'python-setup'],
      guardrails: ['tests', 'lint'],
    })
  })

  test('several flavors apply in the written order, and a repeated flavor counts one time', () => {
    const load = (name: string) => loadSessionType(project(), name)
    assert.deepEqual(load('developer+python+game-dev').apm, ['./base', './shared', './python', './game'])
    assert.deepEqual(load('developer+game-dev+python+game-dev').apm, ['./base', './shared', './game', './python'])
    assert.equal(load('developer+python+game-dev').instructions, 'BASE\n\nPYTHON\n\nGAME')
  })

  test('without a flavor, the session type has only the base settings', () => {
    const { instructions, apm, guardrails } = loadSessionType(project(), 'developer')
    assert.deepEqual({ instructions, apm, guardrails }, { instructions: 'BASE\n', apm: ['./base', './shared'], guardrails: ['tests'] })
  })

  test('an overrides file replaces a value after the flavors', () => {
    const folder = createFolder({ [sessionFile('developer')]: FLAVORS, 'low.yml': 'apm: [./only]\n' })
    const changed = applyOverrides(loadSessionType(folder, 'developer+python'), join(folder, 'low.yml'))
    assert.deepEqual([changed.apm, changed.guardrails], [['./only'], ['tests', 'lint']])
  })

  // After the selection, a new definition of a flavor has no effect. An error is better than a key that does nothing.
  test('an overrides file cannot contain flavors', () => {
    const folder = createFolder({ [sessionFile('developer')]: FLAVORS, 'bad.yml': 'flavors: {}\n' })
    assert.throws(() => applyOverrides(loadSessionType(folder, 'developer'), join(folder, 'bad.yml')), /bad\.yml.*flavors/s)
  })

  test('an unknown flavor lists the flavors of the session type', () => {
    for (const name of ['developer+pyton', 'developer+python+', 'developer+constructor']) {
      assert.throws(() => loadSessionType(project(), name), /"developer" has no flavor.*python, game-dev/s, name)
    }
  })

  test('a flavor cannot select a model, and the message names the flavor and the key', () => {
    const folder = createFolder({ [sessionFile('developer')]: `${MODEL}flavors: { python: { ${MODEL.trim()} } }\n` })
    assert.throws(() => loadSessionType(folder, 'developer'), /flavors\.python: .*model/)
  })

  test('M9: a flavor cannot select the permission mode', () => {
    const folder = createFolder({ [sessionFile('developer')]: `${MODEL}flavors: { python: { permission_mode: plan } }\n` })
    assert.throws(() => loadSessionType(folder, 'developer'), /flavors\.python: .*permission_mode/)
  })

  test('A5: a flavor cannot select the autonomy', () => {
    const folder = createFolder({ [sessionFile('developer')]: `${MODEL}flavors: { python: { autonomy: auto } }\n` })
    assert.throws(() => loadSessionType(folder, 'developer'), /flavors\.python: .*autonomy/)
  })

  test('the name of a flavor cannot contain the separator or a path', () => {
    for (const name of ['c++', 'a/b', '']) {
      const folder = createFolder({ [sessionFile('developer')]: `${MODEL}flavors: { "${name}": {} }\n` })
      assert.throws(() => loadSessionType(folder, 'developer'), /letters, digits/, name)
    }
  })

  test('session list shows the flavors, and session guardrails accepts them', async () => {
    const folder = createFolder({
      [sessionFile('developer')]: FLAVORS,
      '.asm/guardrails/tests/guardrail.yml': 'use: command\noptions: { run: a }\n',
      '.asm/guardrails/lint/guardrail.yml': 'use: command\noptions: { run: b }\n',
    })
    assert.equal((await runAgent(folder, ['session', 'list'])).stdout, 'developer  Writes code  +python +game-dev\n')
    assert.match((await runAgent(folder, ['session', 'guardrails', 'developer+python'])).stdout, /^tests .*\nlint /)
  })
})

// H39
describe('the key claude', () => {
  const wrong = [
    { name: 'a model with a provider', text: 'claude: { subagent_model: anthropic/claude-haiku-5-5 }', message: /claude\.subagent_model: .*claude-haiku-5-5/ },
    { name: 'an alias for the background model', text: 'claude: { background_model: haiku }', message: /claude\.background_model: .*claude-haiku-5-5/ },
    { name: 'a time limit without a unit', text: 'claude: { guardrail_timeout: 60 }', message: /claude\.guardrail_timeout: .*/ },
    { name: 'a time limit with a wrong unit', text: 'claude: { guardrail_timeout: 60x }', message: /claude\.guardrail_timeout: .*30m or 1h/ },
    { name: 'an unknown key', text: 'claude: { model: haiku }', message: /claude: .*model/ },
    { name: 'a flavor with the key', text: 'flavors: { small: { claude: { subagent_model: haiku } } }', message: /flavors\.small: .*claude/ },
  ]
  for (const { name, text, message } of wrong) {
    test(`${name} is an error`, () => {
      const project = createFolder({ [sessionFile('dev')]: `${MODEL}${text}\n` })
      assert.throws(() => loadSessionType(project, 'dev'), message)
    })
  }

  test('the sub-agents can have an alias of Claude Code', () => {
    const project = createFolder({ [sessionFile('dev')]: `${MODEL}claude: { subagent_model: haiku, background_model: claude-haiku-5-5 }\n` })
    assert.deepEqual(loadSessionType(project, 'dev').claude, { subagent_model: 'haiku', background_model: 'claude-haiku-5-5', guardrail_timeout: 3_600_000 })
  })

  // H31
  test('guardrail_timeout has the format of ticket_timeout, and 60m is the default', () => {
    const limit = (text: string) => loadSessionType(createFolder({ [sessionFile('dev')]: `${MODEL}${text}\n` }), 'dev').claude.guardrail_timeout
    assert.deepEqual([limit(''), limit('claude: {}'), limit('claude: { guardrail_timeout: 1s }'), limit('claude: { guardrail_timeout: 5m }')], [3_600_000, 3_600_000, 1000, 300_000])
  })
})
