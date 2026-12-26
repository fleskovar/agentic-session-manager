import { execFile, spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'
import { UserError } from '../../domain/user-error.ts'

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

/** The OpenCode program that this tool contains. */
export class OpenCode {
  static readonly path: string = join(dirname(PACKAGE), 'bin/opencode.exe')
  static readonly version: string = (JSON.parse(readFileSync(PACKAGE, 'utf8')) as { version: string }).version
  readonly environment: NodeJS.ProcessEnv
  // OpenCode needs about one second for each list, so this object keeps them until the next login.
  #connected?: Promise<string[]>
  #models?: Promise<string[]>

  constructor(environment: NodeJS.ProcessEnv) {
    this.environment = environment
  }

  /** The providers with an account or an environment variable. An account that needs a new login is not in the list. */
  connectedProviders(): Promise<string[]> {
    this.#connected ??= this.#read('auth', 'list', '--format', 'json').then((output) =>
      (JSON.parse(output) as Integration[]).filter(({ connections }) => connections.some(({ status }) => !status)).map(({ id }) => id))
    return this.#connected
  }

  /** The models that the accounts offer. */
  models(): Promise<string[]> {
    this.#models ??= this.#read('models').then((output) => output.split('\n').map((line) => line.trim()))
    return this.#models
  }

  /** Shows the login of OpenCode in the terminal. Returns false when the person cancels it. */
  login(provider: string): boolean {
    this.#connected = undefined
    this.#models = undefined
    return spawnSync(OpenCode.path, ['auth', 'login', '--standalone', provider], { env: this.environment, stdio: 'inherit' }).status === 0
  }

  async #read(...args: string[]): Promise<string> {
    try {
      // A session does not use the free models, because their providers can keep the code.
      const env = { ...this.environment, OPENCODE_DISABLE_FREE_MODELS: '1' }
      const { stdout } = await promisify(execFile)(OpenCode.path, [...args, '--standalone'], { env, maxBuffer: 64 * 1024 * 1024 })
      return stdout
    } catch (error) {
      throw new UserError(`OpenCode cannot list the accounts and the models.\n${error instanceof Error ? error.message : error}`, { cause: error })
    }
  }
}
