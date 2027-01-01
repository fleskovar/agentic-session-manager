import { execFile, spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { createInterface } from 'node:readline'
import { promisify } from 'node:util'
import type { AgentConnection } from '../../domain/agent-connection.ts'
import { SessionModels } from '../../domain/session-models.ts'
import type { SessionType } from '../../domain/session.ts'
import { UserError } from '../../domain/user-error.ts'
import { AgentConversation } from './agent-conversation.ts'
import { prepareDatabase } from './database.ts'
import { TextModel } from './text-model.ts'

const START_TIME_MS = 60_000
const PACKAGE = createRequire(import.meta.url).resolve('@opencode/cli/package.json')

/** A part of the output of "opencode auth list --format json". */
interface Integration {
  id: string
  connections: Connection[]
}

interface Connection {
  /** OpenCode writes it only when the account needs a new login. */
  status?: object
}

/** What OpenCode needs to start a session. */
export interface SessionStart {
  /** The folder where the agent works. */
  project: string
  sessionType: SessionType
  /** The folder ".opencode" of the session folder. */
  configFolder: string
}

/** The OpenCode program that this tool contains. Only this class starts it. */
export class OpenCode {
  static readonly #path: string = join(dirname(PACKAGE), 'bin/opencode.exe')
  static readonly #version: string = (JSON.parse(readFileSync(PACKAGE, 'utf8')) as { version: string }).version
  readonly environment: NodeJS.ProcessEnv
  // OpenCode needs about one second for each list, so this object keeps them until the next login.
  #connected?: Promise<string[]>
  #models?: Promise<string[]>

  constructor(environment: NodeJS.ProcessEnv) {
    this.environment = environment
  }

  /** Creates the database of OpenCode one time, before the first other call. */
  static prepareDatabase(): Promise<void> {
    return prepareDatabase(OpenCode.#path, OpenCode.#version)
  }

  /** A session in the terminal of the person. With a prompt, the agent does one task and OpenCode ends. Returns the exit code. */
  static async run({ project, sessionType, configFolder }: SessionStart, prompt?: string): Promise<number> {
    const env = OpenCode.#environmentOf(sessionType, configFolder)
    // Only a session in the terminal replaces a model that is not available. The list comes from the configuration of this session.
    if (prompt === undefined && !(await OpenCode.#listModels(env, project)).includes(sessionType.model)) {
      throw new UserError(`Model unavailable: ${sessionType.model}\nIts provider does not have this model. Correct the name in the session type.`)
    }
    // "--auto" allows each tool call that no rule denies. In the other permission modes, the gate in the plugin decides.
    const args = prompt === undefined
      ? ['--standalone']
      : ['run', '--standalone', ...(sessionType.permission_mode === 'allow_all' ? ['--auto'] : []), '--model', new SessionModels(sessionType).reference(), '--', prompt]
    const child = spawn(OpenCode.#path, args, { cwd: project, env, stdio: 'inherit' })
    return OpenCode.#waitInTerminal(child)
  }

  /** Starts a private server for the conversation of a ticket. Other processes of this tool can then reach the agent. */
  static async serve({ project, sessionType, configFolder }: SessionStart, prompt: string): Promise<AgentConversation> {
    const password = randomBytes(32).toString('hex')
    const env = { ...OpenCode.#environmentOf(sessionType, configFolder), OPENCODE_SERVER_PASSWORD: password }
    // With "--stdio", the server ends when this process ends, also after a crash. In its own process group, Ctrl+C does not reach it.
    const server = spawn(OpenCode.#path, ['serve', '--stdio', '--hostname', '127.0.0.1', '--port', '0'], { cwd: project, env, detached: true, stdio: ['pipe', 'pipe', 'inherit'] })
    const url = await OpenCode.#urlOf(server)
    return AgentConversation.start(server, { url, password }, { directory: project, model: TextModel.referenceOf(new SessionModels(sessionType).reference()), prompt })
  }

  /** Shows the conversation of a ticket in the terminal. The agent continues when the person leaves. */
  static watch({ url, password, conversation }: AgentConnection): Promise<number> {
    const { OPENCODE_CONFIG, OPENCODE_CONFIG_CONTENT, ...inherited } = process.env
    const child = spawn(OpenCode.#path, ['--server', url, '--session', conversation], { env: { ...inherited, OPENCODE_SERVER_PASSWORD: password }, stdio: 'inherit' })
    return OpenCode.#waitInTerminal(child)
  }

  /** The terminal sends Ctrl+C to OpenCode too. This process must stay, for example to delete the session folder. */
  static async #waitInTerminal(child: ChildProcess): Promise<number> {
    const ignoreInterrupt = () => {}
    const forwardTermination = () => child.kill('SIGTERM')
    process.on('SIGINT', ignoreInterrupt).on('SIGTERM', forwardTermination)
    try {
      const [code] = await once(child, 'exit') as [number | null]
      return code ?? 1
    } finally {
      process.off('SIGINT', ignoreInterrupt).off('SIGTERM', forwardTermination)
    }
  }

  /** The first line of the server has its address. The other lines go to stderr. */
  static #urlOf(server: ChildProcess): Promise<string> {
    return new Promise((resolve, reject) => {
      const fail = (problem: string) => {
        server.kill('SIGKILL')
        reject(new Error(`The server of OpenCode did not start: ${problem}`))
      }
      const timer = setTimeout(() => fail(`it gave no address in ${START_TIME_MS / 1000} seconds.`), START_TIME_MS)
      server.once('error', ({ message }) => fail(message))
      server.once('exit', (code, signal) => fail(`it ended with ${signal ?? `exit code ${code}`}.`))
      if (!server.stdout) return fail('it has no output.')
      createInterface(server.stdout).on('line', (line) => {
        const [url] = /http:\/\/[\d.]+:\d+/.exec(line) ?? []
        if (url === undefined) return console.error(line)
        clearTimeout(timer)
        resolve(url)
      })
    })
  }

  static #environmentOf({ project_assets }: SessionType, configFolder: string): NodeJS.ProcessEnv {
    const { OPENCODE_DISABLE_PROJECT_CONFIG, OPENCODE_DISABLE_CLAUDE_CODE, OPENCODE_CONFIG, OPENCODE_CONFIG_CONTENT, ...inherited } = process.env
    const isolation = project_assets === 'all' ? {} : { OPENCODE_DISABLE_PROJECT_CONFIG: '1', OPENCODE_DISABLE_CLAUDE_CODE: '1' }
    return { ...inherited, ...isolation, OPENCODE_CONFIG_DIR: configFolder }
  }

  /** The providers with an account or an environment variable. An account that needs a new login is not in the list. */
  connectedProviders(): Promise<string[]> {
    this.#connected ??= OpenCode.#read(['auth', 'list', '--format', 'json'], this.environment).then((output) =>
      (JSON.parse(output) as Integration[]).filter(({ connections }) => connections.some(({ status }) => !status)).map(({ id }) => id))
    return this.#connected
  }

  /** The models that the accounts offer. */
  models(): Promise<string[]> {
    this.#models ??= OpenCode.#listModels(this.environment)
    return this.#models
  }

  /** Shows the login of OpenCode in the terminal. Returns false when the person cancels it. */
  login(provider: string): boolean {
    this.#connected = undefined
    this.#models = undefined
    return spawnSync(OpenCode.#path, ['auth', 'login', '--standalone', provider], { env: this.environment, stdio: 'inherit' }).status === 0
  }

  static async #listModels(env: NodeJS.ProcessEnv, folder?: string): Promise<string[]> {
    const output = await OpenCode.#read(['models'], env, folder)
    return output.split('\n').map((line) => line.trim())
  }

  static async #read(args: string[], env: NodeJS.ProcessEnv, folder?: string): Promise<string> {
    try {
      const { stdout } = await promisify(execFile)(OpenCode.#path, [...args, '--standalone'], { cwd: folder, env, maxBuffer: 64 * 1024 * 1024 })
      return stdout
    } catch (error) {
      throw new UserError(`OpenCode cannot list the accounts and the models.\n${error instanceof Error ? error.message : error}`, { cause: error })
    }
  }
}
