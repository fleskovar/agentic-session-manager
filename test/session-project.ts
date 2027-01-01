import { execFileSync } from 'node:child_process'
import type { FakeModel } from './fake-model.ts'
import { createFolder, runAgent, sessionFile } from './support.ts'

type ProjectOptions = {
  /** Lines of the session type. */
  settings?: string
  modelName?: string
  files?: Record<string, string>
  home?: Record<string, string>
}

/** A git project with the session type "dev", which uses the fake model. Sessions cannot reach other servers. */
export function createSessionProject(model: FakeModel, { settings = '', modelName = 'fake/fake', files = {}, home = {} }: ProjectOptions = {}) {
  // Lines that start with "opencode_agents:" go into the "opencode" key.
  const agents = /^opencode_agents:(.*)$/m.exec(settings)?.[1]
  const project = createFolder({
    ...files,
    [sessionFile('dev')]: `model: ${modelName}
opencode:
  ${agents ? `agents: ${agents}` : ''}
  providers:
    fake:
      name: Fake
      package: "@opencode/ai/providers/openai-compatible"
      settings: { baseURL: "${model.url}", apiKey: x }
      models:
        fake: { name: fake, limit: { context: 100000, output: 1000 }, variants: [{ id: high, body: { effort_marker: HIGH } }] }
        # Each answer of the fake model has 10 input and 5 output tokens, so it costs 0.02 USD.
        priced: { name: priced, limit: { context: 100000, output: 1000 }, cost: { input: 1000, output: 2000 } }
    other:
      name: Other
      package: "@opencode/ai/providers/openai-compatible"
      settings: { baseURL: "${model.url}", apiKey: x }
      models:
        cheap: { name: cheap, limit: { context: 100000, output: 1000 } }
    # The free models of OpenCode have no account. Here, the fake model gets their requests.
    opencode: { settings: { baseURL: "${model.url}" } }
${settings.replace(/^opencode_agents:.*\n/m, '')}`,
  })
  const git = (...args: string[]) => execFileSync('git', args, { cwd: project, encoding: 'utf8' })
  git('init', '--quiet', '--initial-branch=main')
  git('config', 'user.name', 'Test')
  git('config', 'user.email', 'test@example.com')

  const temporary = createFolder({})
  // This address accepts no connection.
  const blocked = 'http://127.0.0.1:9'
  const env = {
    HOME: createFolder(home),
    XDG_STATE_HOME: '',
    TMPDIR: temporary,
    HTTP_PROXY: blocked,
    HTTPS_PROXY: blocked,
    NO_PROXY: '127.0.0.1,localhost',
    OPENCODE_DISABLE_MODELS_FETCH: '1',
  }
  const agent = (...args: string[]) => runAgent(project, args, env)
  const run = (prompt: string, ...options: string[]) => agent('session', 'new', 'dev', '--prompt', prompt, ...options)
  return { project, temporary, env, git, agent, run, sentText: model.sentText }
}
