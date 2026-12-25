import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, describe, test } from 'node:test'
import { startFakeModel, type FakeModel } from './fake-model.ts'
import { createFolder, runAgent, sessionFile } from './support.ts'

const SKILL = (name: string) => `---\nname: ${name}\ndescription: Description of ${name}\n---\nText.\n`
const PACKAGE = {
  'apm.yml': 'name: demo\nversion: 1.0.0\n',
  '.apm/skills/session-skill/SKILL.md': SKILL('session-skill'),
  '.apm/agents/session-helper.agent.md': '---\nname: session-helper\ndescription: Helps the session\ntools: Read, Grep\n---\nHelp.\n',
  '.apm/instructions/rule.instructions.md': '---\ndescription: Rule\napplyTo: "**"\n---\nSESSION-INSTRUCTION\n',
}

describe('agent session new', { concurrency: 4 }, () => {
  let model: FakeModel
  before(async () => { model = await startFakeModel() })
  after(() => model.close())

  /** A project with its own assets, and a session type that uses the fake model and a local agent package. */
  function createProject(settings = '', modelName = 'fake/fake') {
    const temporary = createFolder({})
    const home = createFolder({ '.claude/skills/home-skill/SKILL.md': SKILL('home-skill'), '.agents/skills/home-skill2/SKILL.md': SKILL('home-skill2') })
    const project = createFolder({
      'AGENTS.md': 'PROJECT-INSTRUCTION\n',
      '.opencode/skills/project-skill/SKILL.md': SKILL('project-skill'),
      '.claude/skills/claude-skill/SKILL.md': SKILL('claude-skill'),
      ...Object.fromEntries(Object.entries(PACKAGE).map(([path, text]) => [`.agent_sessions/session_types/dev/package/${path}`, text])),
      [sessionFile('dev')]: `model: ${modelName}
apm: [./package]
opencode:
  providers:
    fake:
      name: Fake
      package: "@opencode/ai/providers/openai-compatible"
      settings: { baseURL: "${model.url}", apiKey: x }
      models:
        fake: { name: fake, limit: { context: 100000, output: 1000 }, variants: [{ id: high, body: { effort_marker: HIGH } }] }
${settings}`,
    })
    execFileSync('git', ['init', '--quiet'], { cwd: project })
    // The proxy address accepts no connection, so a session cannot reach a real provider.
    const blocked = 'http://127.0.0.1:9'
    const env = { HOME: home, TMPDIR: temporary, HTTP_PROXY: blocked, HTTPS_PROXY: blocked, NO_PROXY: '127.0.0.1,localhost', OPENCODE_DISABLE_MODELS_FETCH: '1' }
    const run = (prompt: string, ...options: string[]) => runAgent(project, ['session', 'new', 'dev', '--prompt', prompt, ...options], env)
    /** All text that the agent sent to the model for this prompt. */
    const sentText = (prompt: string) => {
      const request = model.requests.find(({ messages }) => messages.some(({ role, content }) => role === 'user' && JSON.stringify(content).includes(prompt)))
      assert.ok(request, `The model got no request for "${prompt}".`)
      return JSON.stringify(request)
    }
    return { project, temporary, run, sentText }
  }

  const sessionFolders = (temporary: string) => readdirSync(temporary).filter((name) => name.startsWith('agent-session-'))

  // S2, S4 (instructions is the default)
  test('the agent sees the session assets and the project instructions, and no other asset', async () => {
    const { run, sentText } = createProject()
    const result = await run('prompt-default')
    assert.equal(result.code, 0, result.stderr)
    const text = sentText('prompt-default')
    for (const visible of ['session-skill', 'session-helper', 'SESSION-INSTRUCTION', 'PROJECT-INSTRUCTION']) assert.ok(text.includes(visible), `${visible} is absent`)
    for (const hidden of ['project-skill', 'claude-skill', 'home-skill']) assert.ok(!text.includes(hidden), `${hidden} is visible`)
  })

  // S4
  test('project_assets none also hides the project instructions', async () => {
    const { run, sentText } = createProject('project_assets: none\n')
    const result = await run('prompt-none')
    assert.equal(result.code, 0, result.stderr)
    const text = sentText('prompt-none')
    assert.ok(text.includes('session-skill'))
    for (const hidden of ['PROJECT-INSTRUCTION', 'project-skill', 'claude-skill', 'home-skill']) assert.ok(!text.includes(hidden), `${hidden} is visible`)
  })

  // S4
  test('project_assets all shows the project assets and the session assets', async () => {
    const { run, sentText } = createProject('project_assets: all\n')
    const result = await run('prompt-all')
    assert.equal(result.code, 0, result.stderr)
    const text = sentText('prompt-all')
    for (const visible of ['session-skill', 'session-helper', 'SESSION-INSTRUCTION', 'PROJECT-INSTRUCTION', 'project-skill', 'claude-skill', 'home-skill']) assert.ok(text.includes(visible), `${visible} is absent`)
  })

  // S3, S6
  test('a session leaves no file in the project and deletes its folder', async () => {
    const { project, temporary, run } = createProject()
    const status = () => execFileSync('git', ['status', '--short', '--ignored', '--untracked-files=all'], { cwd: project, encoding: 'utf8' })
    const before = status()
    const result = await run('prompt-clean')
    assert.equal(result.code, 0, result.stderr)
    assert.equal(status(), before)
    assert.deepEqual(sessionFolders(temporary), [])
  })

  // S5
  test('two sessions of one project can run at the same time', async () => {
    const { temporary, run, sentText } = createProject()
    // OpenCode can fail when two processes create its database at the same time. The first session creates it.
    assert.equal((await run('prompt-database')).code, 0)
    const results = await Promise.all([run('prompt-first', '--keep'), run('prompt-second', '--keep')])
    assert.deepEqual(results.map(({ code }) => code), [0, 0])
    assert.equal(sessionFolders(temporary).length, 2)
    for (const prompt of ['prompt-first', 'prompt-second']) assert.ok(sentText(prompt).includes('session-skill'))
  })

  // S6
  test('--keep keeps the session folder and prints its path', async () => {
    const { temporary, run } = createProject()
    const result = await run('prompt-keep', '--keep')
    const [folder] = sessionFolders(temporary)
    assert.ok(folder)
    assert.ok(result.stderr.includes(folder), result.stderr)
  })

  // S8
  test('a session with an unavailable model fails and calls no model', async () => {
    const { run } = createProject('', 'absent/model')
    const result = await run('prompt-absent')
    assert.equal(result.code, 1)
    assert.match(result.stdout + result.stderr, /absent\/model/)
    assert.ok(!model.requests.some((request) => JSON.stringify(request).includes('prompt-absent')))
  })

  // S8: an agent can select its own model, and the session must not use a different provider for it.
  test('the session configuration permits only the provider of the model', async () => {
    const { temporary, run } = createProject()
    await run('prompt-policy', '--keep')
    const config = JSON.parse(readFileSync(join(temporary, sessionFolders(temporary)[0]!, '.opencode/opencode.json'), 'utf8'))
    assert.deepEqual(config.policies.filter(({ action }: { action: string }) => action === 'provider.use'), [
      { action: 'provider.use', resource: '*', effect: 'deny' },
      { action: 'provider.use', resource: 'fake', effect: 'allow' },
    ])
  })

  /** The result of the shell command that the fake model requested. */
  const toolResult = (command: string) => {
    const request = model.requests.find(({ messages }) => messages.at(-1)?.role === 'tool' && JSON.stringify(messages).includes(`RUN ${command}`))
    return JSON.stringify(request?.messages.at(-1)?.content)
  }

  test('a tool call that no rule denies runs without a question', async () => {
    const { run } = createProject()
    await run('RUN echo free-$((40 + 2))')
    assert.match(toolResult('echo free-'), /free-42/)
  })

  // A downloaded agent must not weaken a rule of the session type.
  test('an agent that allows all commands cannot override a deny rule of the session', async () => {
    const { run } = createProject(`  agents: { build: { permissions: [{ action: shell, resource: "*", effect: allow }] } }
permissions: [{ action: shell, resource: "echo secret *", effect: deny }]
`)
    await run('RUN echo secret $((40 + 2))')
    assert.match(toolResult('echo secret'), /Blocked by configuration policy/)
  })

  test('effort selects the variant of the model', async () => {
    const { run, sentText } = createProject('effort: high\n')
    const result = await run('prompt-effort')
    assert.equal(result.code, 0, result.stderr)
    assert.ok(sentText('prompt-effort').includes('HIGH'))
  })

  test('setup commands run in the project folder before the agent', async () => {
    const { project, run } = createProject('setup: ["echo ready > setup.txt"]\n')
    const result = await run('prompt-setup')
    assert.equal(result.code, 0, result.stderr)
    assert.equal(readFileSync(join(project, 'setup.txt'), 'utf8'), 'ready\n')
  })

  test('a failed setup command stops the start and deletes the session folder', async () => {
    const { temporary, run } = createProject('setup: ["echo broken >&2; exit 3"]\n')
    const result = await run('prompt-setup-fails')
    assert.equal(result.code, 1)
    assert.match(result.stderr, /broken[\s\S]*exit 3/)
    assert.deepEqual(sessionFolders(temporary), [])
    assert.ok(!model.requests.some((request) => JSON.stringify(request).includes('prompt-setup-fails')))
  })

  test('a failed apm command stops the start and shows the output of apm', async () => {
    const { project, run } = createProject()
    const absent = join(project, 'overrides.yml')
    execFileSync('sh', ['-c', `echo 'apm: [./absent-package]' > '${absent}'`])
    const result = await run('prompt-apm-fails', '--overrides-file', absent)
    assert.equal(result.code, 1)
    assert.match(result.stderr, /absent-package/)
  })

  // The included session types deny "git push" with this setting.
  test('MCP servers and permission rules reach the OpenCode configuration', async () => {
    const { temporary, run } = createProject(`mcp: [{ name: demo-mcp, registry: false, transport: stdio, command: echo, args: [hi] }]
permissions: [{ action: shell, resource: "git push *", effect: deny }]
`)
    await run('prompt-mcp', '--keep')
    const folder = join(temporary, sessionFolders(temporary)[0]!)
    assert.ok(existsSync(join(folder, '.opencode/skills/session-skill/SKILL.md')))
    const config = JSON.parse(readFileSync(join(folder, '.opencode/opencode.json'), 'utf8'))
    assert.deepEqual(config.mcp.servers['demo-mcp'].command, ['echo', 'hi'])
    assert.deepEqual(config.permissions, [{ action: 'shell', resource: 'git push *', effect: 'deny' }])
  })
})
