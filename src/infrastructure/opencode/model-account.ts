import { spawnSync, type StdioOptions } from 'node:child_process'
import { UserError } from '../../domain/user-error.ts'
import type { OpenCode } from './open-code.ts'

/** The account of one model provider. OpenCode does the login and keeps the key. */
export class ModelAccount {
  readonly provider: string
  protected readonly openCode: OpenCode

  constructor(provider: string, openCode: OpenCode) {
    this.provider = provider
    this.openCode = openCode
  }

  /** Returns the class that knows the login of this provider. */
  static for(provider: string, openCode: OpenCode): ModelAccount {
    return provider === ClaudeAccount.provider ? new ClaudeAccount(openCode) : new ModelAccount(provider, openCode)
  }

  async isConnected(): Promise<boolean> {
    return (await this.openCode.connectedProviders()).includes(this.provider)
  }

  /** Starts the login. For a connected account, the new login replaces the old one. */
  async connect(): Promise<void> {
    if (this.openCode.login(this.provider) && await this.isConnected()) return
    throw new UserError(`The login for "${this.provider}" did not succeed. To try again: agent login ${this.provider}\nIf this is your own provider, write it in "opencode.providers" of the session type.`)
  }
}

/** The Claude subscription. OpenCode uses it through Claude Code, so Claude Code must have a login too. */
export class ClaudeAccount extends ModelAccount {
  static readonly provider = 'claude-agent'
  readonly #environment: NodeJS.ProcessEnv

  constructor(openCode: OpenCode) {
    super(ClaudeAccount.provider, openCode)
    this.#environment = ClaudeAccount.withoutApiKey(openCode.environment)
  }

  /** Claude Code uses the API key before the subscription, and the models then cost API money. */
  static withoutApiKey({ ANTHROPIC_API_KEY, ...environment }: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
    return environment
  }

  /** OpenCode does not see that Claude Code has no login. */
  override async isConnected(): Promise<boolean> {
    return this.#runClaude('status', 'ignore') && await super.isConnected()
  }

  override async connect(): Promise<void> {
    const mustReplace = await this.isConnected()
    // OpenCode also connects without a login of Claude Code, and "isConnected" finds that.
    if (mustReplace || !this.#runClaude('status', 'ignore')) this.#runClaude('login', 'inherit')
    await super.connect()
  }

  #runClaude(command: 'status' | 'login', stdio: StdioOptions): boolean {
    const { status, error } = spawnSync('claude', ['auth', command], { env: this.#environment, stdio })
    if (error && command === 'login') throw new UserError('The program "claude" is not available. Install Claude Code: https://claude.com/claude-code', { cause: error })
    return status === 0
  }
}
