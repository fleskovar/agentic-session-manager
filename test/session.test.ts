import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, describe, test } from 'node:test'
import { startFakeModel, type FakeModel } from './fake-model.ts'
import { createSessionProject } from './session-project.ts'
import { createFolder } from './support.ts'

const SKILL = (name: string) => `---\nname: ${name}\ndescription: Description of ${name}\n---\nText.\n`
const PACKAGE = {
  'apm.yml': 'name: demo\nversion: 1.0.0\n',
  '.apm/skills/session-skill/SKILL.md': SKILL('session-skill'),
  '.apm/agents/session-helper.agent.md': '---\nname: session-helper\ndescription: Helps the session\ntools: Read, Grep\n---\nHelp.\n',
  '.apm/agents/model-helper.agent.md': '---\nname: model-helper\ndescription: Has its own model\nmodel: fake/fake\n---\nMODEL-HELPER-PROMPT\n',
  '.apm/instructions/rule.instructions.md': '---\ndescription: Rule\napplyTo: "**"\n---\nSESSION-INSTRUCTION\n',
}

describe('asm session new', { concurrency: 4 }, () => {
  let model: FakeModel
  before(async () => { model = await startFakeModel() })
  after(() => model.close())

  /** A project with its own assets, and a session type that uses the fake model and a local agent package. */
  const createProject = (settings = '', modelName = 'fake/fake') => createSessionProject(model, {
    settings: `apm: [./dev/package]\n${settings}`,
    modelName,
    home: { '.claude/skills/home-skill/SKILL.md': SKILL('home-skill'), '.agents/skills/home-skill2/SKILL.md': SKILL('home-skill2') },
    files: {
      'AGENTS.md': 'PROJECT-INSTRUCTION\n',
      '.opencode/skills/project-skill/SKILL.md': SKILL('project-skill'),
      '.claude/skills/claude-skill/SKILL.md': SKILL('claude-skill'),
      ...Object.fromEntries(Object.entries(PACKAGE).map(([path, text]) => [`.asm/session_types/dev/package/${path}`, text])),
    },
  })

  const sessionFolders = (temporary: string) => readdirSync(temporary).filter((name) => name.startsWith('asm-session-'))

  // S2, S4 (instructions is the default)
  test('the agent sees the session assets and the project instructions, and no other asset', async () => {
    const { run, sentText } = createProject()
    const result = await run('prompt-default')
    assert.equal(result.code, 0, result.stderr)
    const text = sentText('prompt-default')
    for (const visible of ['session-skill', 'session-helper', 'SESSION-INSTRUCTION', 'PROJECT-INSTRUCTION']) assert.ok(text.includes(visible), `${visible} is absent`)
    for (const hidden of ['project-skill', 'claude-skill', 'home-skill']) assert.ok(!text.includes(hidden), `${hidden} is visible`)
  })

  test('H39: OpenCode ignores the key claude', async () => {
    const { run, sentText } = createProject('claude: { subagent_model: haiku, background_model: claude-haiku-5-5 }\n')
    const result = await run('prompt-claude-key')
    assert.equal(result.code, 0, result.stderr)
    assert.doesNotMatch(sentText('prompt-claude-key'), /haiku/)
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

  test('the model gets the instructions of the session type, also when the project assets are hidden', async () => {
    const { run, sentText } = createProject('project_assets: none\ninstructions: |\n  INLINE-FIRST-LINE\n  INLINE-SECOND-LINE\n')
    const result = await run('prompt-inline')
    assert.equal(result.code, 0, result.stderr)
    for (const visible of ['INLINE-FIRST-LINE', 'INLINE-SECOND-LINE', 'SESSION-INSTRUCTION']) assert.ok(sentText('prompt-inline').includes(visible), `${visible} is absent`)
  })

  test('A4: a session with --prompt works as auto, also when its type has the value ask', async () => {
    const { run, sentText } = createProject('autonomy: ask\n')
    const result = await run('prompt-autonomy')
    assert.equal(result.code, 0, result.stderr)
    assert.match(sentText('prompt-autonomy'), /decide yourself/i)
    const request = model.requests.find(({ messages }) => JSON.stringify(messages).includes('prompt-autonomy'))
    assert.ok(!request?.tools?.some(({ function: { name } }) => name === 'question'))
  })

  test('A4: --prompt with --autonomy ask is an error that gives the reason', async () => {
    const { run } = createProject()
    const { code, stderr } = await run('prompt-ask', '--autonomy', 'ask')
    assert.equal(code, 1)
    assert.match(stderr, /--autonomy ask.*--prompt.*nobody/s)
  })

  test('A5: an unknown value of --autonomy names the valid values, and other commands refuse the option', async () => {
    const { run, agent } = createProject()
    const value = await run('prompt-value', '--autonomy', 'high')
    assert.equal(value.code, 1)
    assert.match(value.stderr, /autonomy.*"ask"\|"auto"/s)
    const command = await agent('session', 'list', '--autonomy', 'auto')
    assert.equal(command.code, 1)
    assert.match(command.stderr, /--autonomy only with/)
  })

  test('a session gets the instructions, the packages and the guardrails of its flavors, and stats show the flavors', async () => {
    const { project, agent, sentText } = createSessionProject(model, {
      settings: `instructions: BASE-TEXT
flavors:
  first: { instructions: FIRST-TEXT, apm: [./dev/package], setup: ["echo setup > setup.txt"] }
  second: { instructions: SECOND-TEXT, guardrails: [check] }
  third: { instructions: THIRD-TEXT }
`,
      files: {
        ...Object.fromEntries(Object.entries(PACKAGE).map(([path, text]) => [`.asm/session_types/dev/package/${path}`, text])),
        '.asm/guardrails/check/guardrail.yml': 'use: command\noptions: { run: touch checked }\n',
      },
    })
    const { code, stderr } = await agent('session', 'new', 'dev+first+second', '--prompt', 'prompt-flavors')
    assert.equal(code, 0, stderr)
    const text = sentText('prompt-flavors')
    for (const visible of ['BASE-TEXT', 'FIRST-TEXT', 'SECOND-TEXT', 'session-skill', 'SESSION-INSTRUCTION']) assert.ok(text.includes(visible), `${visible} is absent`)
    assert.ok(!text.includes('THIRD-TEXT'), 'the session has a flavor that nobody selected')
    for (const file of ['setup.txt', 'checked']) assert.ok(existsSync(join(project, file)), `${file} is absent`)
    assert.match((await agent('stats')).stdout, /^dev\+first\+second /m)
  })

  test('an unknown flavor stops the start before a file changes', async () => {
    const { project, agent } = createSessionProject(model, { settings: 'setup: ["touch setup.txt"]\nflavors: { first: {} }\n' })
    const { code, stderr } = await agent('session', 'new', 'dev+frist', '--prompt', 'prompt-unknown-flavor')
    assert.equal(code, 1)
    assert.match(stderr, /"dev" has no flavor "frist".*first/)
    assert.ok(!existsSync(join(project, 'setup.txt')))
  })

  test('a session loads the plugins of its own session type, and its guardrails still run', async () => {
    const plugin = (tool: string) => `export default { id: ${tool}, setup: ({ tool }) => tool.transform((tools) => tools.add({
      name: ${tool}, description: 'Test', input: { type: 'object', properties: {} }, options: { codemode: false }, execute: async () => ({ content: 'ok' }),
    })) }\n`
    const { project, run, sentText } = createSessionProject(model, {
      settings: 'guardrails: [check]\n',
      files: {
        // The name of the plugin of the tool. This file must not replace it.
        '.asm/session_types/dev/plugins/agentic-session-manager.ts': `import { NAME } from './lib/name.ts'\n${plugin('NAME')}`,
        '.asm/session_types/dev/plugins/lib/name.ts': `export const NAME: string = 'typescript_tool'\n`,
        '.asm/session_types/dev/plugins/second.js': plugin(`'javascript_tool'`),
        '.asm/session_types/dev/plugins/README.md': 'Not a plugin\n',
        '.asm/session_types/other/plugins/other.ts': plugin(`'other_tool'`),
        '.asm/guardrails/check/guardrail.yml': 'use: command\noptions: { run: touch checked }\n',
      },
    })
    const result = await run('prompt-plugins')
    assert.equal(result.code, 0, result.stderr)
    const text = sentText('prompt-plugins')
    for (const visible of ['typescript_tool', 'javascript_tool']) assert.ok(text.includes(visible), `${visible} is absent`)
    assert.ok(!text.includes('other_tool'), 'the session has a plugin of a different session type')
    assert.ok(existsSync(join(project, 'checked')), 'the guardrail did not run')
  })

  test('an overrides file replaces the instructions of the session type', async () => {
    const { project, run, sentText } = createProject('instructions: INLINE-ORIGINAL\n')
    writeFileSync(join(project, 'other.yml'), 'instructions: INLINE-REPLACED\n')
    const result = await run('prompt-replaced', '-of', join(project, 'other.yml'))
    assert.equal(result.code, 0, result.stderr)
    const text = sentText('prompt-replaced')
    assert.ok(text.includes('INLINE-REPLACED'))
    assert.ok(!text.includes('INLINE-ORIGINAL'))
  })

  // S3, S6
  test('a session leaves no file in the project, except the index of the conversations, and deletes its folder', async () => {
    const { project, temporary, run } = createProject()
    const status = () => execFileSync('git', ['status', '--short', '--ignored', '--untracked-files=all', '--', '.', ':(exclude).asm/conversations'], { cwd: project, encoding: 'utf8' })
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

  // S8: in the terminal, OpenCode would use the model "fake" of the same provider.
  test('a session in the terminal stops when its provider does not have the model', async () => {
    const { agent, temporary } = createProject('', 'fake/typo')
    const { code, stderr } = await agent('session', 'new', 'dev')
    assert.equal(code, 1)
    assert.match(stderr, /Model unavailable: fake\/typo/)
    assert.deepEqual(sessionFolders(temporary), [])
  })

  // S8: an agent can select its own model, and the session must not use a different provider for it.
  test('a session uses a free model of OpenCode, also for a sub-agent', async () => {
    const { run } = createProject('opencode_agents: { explore: { model: opencode/deepseek-v4.1-flash-free } }\n', 'opencode/big-pickle')
    const { code, stderr } = await run('DELEGATE explore FREE-TASK')
    assert.equal(code, 0, stderr)
    assert.equal(JSON.parse(model.sentText('DELEGATE explore FREE-TASK')).model, 'big-pickle')
    assert.equal(model.delegatedRequest('FREE-TASK').model, 'deepseek-v4.1-flash-free')
  })

  test('the session configuration permits only the provider of the model', async () => {
    const { temporary, run } = createProject()
    await run('prompt-policy', '--keep')
    const config = JSON.parse(readFileSync(join(temporary, sessionFolders(temporary)[0]!, '.opencode/opencode.json'), 'utf8'))
    assert.deepEqual(config.policies.filter(({ action }: { action: string }) => action === 'provider.use'), [
      { action: 'provider.use', resource: '*', effect: 'deny' },
      { action: 'provider.use', resource: 'fake', effect: 'allow' },
    ])
  })

  // S8
  test('a sub-agent uses its model from the session type, also from a different provider', async () => {
    const { run, sentText } = createProject('opencode_agents: { explore: { model: other/cheap } }\n')
    const result = await run('DELEGATE explore task-explore')
    assert.equal(result.code, 0, result.stderr)
    assert.equal(model.delegatedRequest('task-explore').model, 'cheap')
    assert.equal(JSON.parse(sentText('DELEGATE explore task-explore')).model, 'fake')
  })

  test('the session type has priority over the model in the agent file of a package', async () => {
    const { run } = createProject('opencode_agents: { model-helper: { model: fake/priced } }\n')
    const result = await run('DELEGATE model-helper task-package')
    assert.equal(result.code, 0, result.stderr)
    const request = model.delegatedRequest('task-package')
    assert.equal(request.model, 'priced')
    assert.ok(JSON.stringify(request).includes('MODEL-HELPER-PROMPT'))
  })

  test('a tool call that no rule denies runs without a question', async () => {
    const { run } = createProject()
    await run('RUN echo free-$((40 + 2))')
    assert.match(model.toolResult('echo free-'), /free-42/)
  })

  // A downloaded agent must not weaken a rule of the session type.
  test('an agent that allows all commands cannot override a deny rule of the session', async () => {
    const { run } = createProject(`opencode_agents: { build: { permissions: [{ action: shell, resource: "*", effect: allow }] } }
permissions: [{ action: shell, resource: "echo secret *", effect: deny }]
`)
    await run('RUN echo secret $((40 + 2))')
    assert.match(model.toolResult('echo secret'), /Blocked by configuration policy/)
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

  // "lpm apm install" and "cdec apm install" do the same: they call "apm install" with a folder of the tool.
  test('a package command adds the assets of a tool, and the project gets no file', async () => {
    const tool = createFolder({
      'apm.yml': 'name: tool\nversion: 1.0.0\ndependencies: { mcp: [{ name: tool-mcp, registry: false, transport: stdio, command: echo, args: [hi] }] }\n',
      '.apm/skills/tool-skill/SKILL.md': SKILL('tool-skill'),
      '.apm/agents/tool-helper.agent.md': '---\nname: tool-helper\ndescription: Helps\n---\nHelp.\n',
      '.apm/instructions/tool.instructions.md': '---\ndescription: Tool\n---\nTOOL-INSTRUCTION\n',
    })
    const { git, temporary, run, sentText } = createSessionProject(model, { settings: `apm_commands: ["apm install ${tool}"]\n` })
    git('add', '--all')
    const result = await run('prompt-package-command', '--keep')
    assert.equal(result.code, 0, result.stderr)
    const configFolder = join(temporary, sessionFolders(temporary)[0]!, '.opencode')
    assert.ok(existsSync(join(configFolder, 'skills/tool-skill/SKILL.md')))
    assert.ok(existsSync(join(configFolder, 'agents/tool-helper.md')))
    assert.deepEqual(Object.keys(JSON.parse(readFileSync(join(configFolder, 'opencode.json'), 'utf8')).mcp.servers), ['tool-mcp'])
    assert.ok(sentText('prompt-package-command').includes('TOOL-INSTRUCTION'))
    assert.equal(git('status', '--short', '--untracked-files=all').split('\n').filter((line) => line.startsWith('??')).length, 0)
  })

  test('a package command that fails stops the start and shows its output', async () => {
    const { run } = createSessionProject(model, { settings: 'apm_commands: ["echo no-such-tool >&2; exit 4"]\n' })
    const result = await run('prompt-package-command-fails')
    assert.equal(result.code, 1)
    assert.match(result.stderr, /exit 4.*exit code 4.*no-such-tool/s)
    assert.ok(!model.requests.some((request) => JSON.stringify(request).includes('prompt-package-command-fails')))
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
    assert.deepEqual(config.permissions, [{ action: 'shell', resource: 'git push *', effect: 'deny' }, { action: 'question', resource: '*', effect: 'deny' }])
  })
})
