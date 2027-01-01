import type { Person } from '../domain/interviewer.ts'
import { SessionModels } from '../domain/session-models.ts'
import type { SessionType } from '../domain/session.ts'
import { UserError } from '../domain/user-error.ts'
import type { Route } from '../domain/worker.ts'
import { ClaudeAccount, ModelAccount } from '../infrastructure/opencode/model-account.ts'
import { OpenCode } from '../infrastructure/opencode/open-code.ts'

/** What a person needs for the login of a provider. Without an entry, the login of OpenCode explains itself. */
const LOGIN_HELP: Record<string, string> = {
  anthropic: 'You need an API key. Create one at https://platform.claude.com/settings/keys, then paste it here.',
  [ClaudeAccount.provider]: 'Use your Claude subscription. Claude Code opens the login in your browser.',
  opencode: 'Select a login method. The paid models need credit in your OpenCode account.',
}

/** Makes sure that a session can use its models before it starts. */
export class ModelAccess {
  /** Only the models that need an account. */
  readonly #models: string[]
  readonly #person: Person
  readonly #usesSubscription: boolean

  /** More than one session type: the routes of a worker can select other models. */
  constructor(sessionTypes: SessionType[], person: Person) {
    const models = sessionTypes.map((sessionType) => new SessionModels(sessionType))
    this.#models = [...new Set(models.flatMap((all) => all.needAccount()))]
    this.#person = person
    this.#usesSubscription = models.some((all) => all.providers().includes(ClaudeAccount.provider))
  }

  /** The session type of a worker and each change that a route makes to it. */
  static forWorker(sessionType: SessionType, route: Route[], person: Person): ModelAccess {
    return new ModelAccess([sessionType, ...route.map(({ set }) => ({ ...sessionType, ...set }))], person)
  }

  /** Leads the person through the login of each missing account. Without a person, it stops with the command that connects the account. */
  async prepare(): Promise<void> {
    if (this.#models.length === 0) return
    await OpenCode.prepareDatabase()
    const openCode = new OpenCode(this.#usesSubscription ? ClaudeAccount.withoutApiKey(process.env) : process.env)
    // Both lists take about one second, so OpenCode makes them at the same time.
    await Promise.all([openCode.connectedProviders(), openCode.models()])
    for (const model of this.#models) await this.#connect(model, openCode)
    for (const model of this.#models) await this.#requireModel(model, openCode)
  }

  /** Removes ANTHROPIC_API_KEY for each program that this program starts, if the session uses the Claude subscription. */
  share(): void {
    if (!this.#usesSubscription || !process.env.ANTHROPIC_API_KEY) return
    console.error('This session does not use ANTHROPIC_API_KEY, because its Claude models use your subscription.')
    delete process.env.ANTHROPIC_API_KEY
  }

  async #connect(model: string, openCode: OpenCode): Promise<void> {
    const account = ModelAccount.for(ModelAccess.#providerOf(model), openCode)
    // Without an account, OpenCode lists only its free models. For a different provider, the list does not show if the account is missing.
    const isFree = account.provider === 'opencode' && (await openCode.models()).includes(model)
    if (isFree || await account.isConnected()) return
    const need = `The model ${model} needs the account "${account.provider}".`
    if (!this.#person.isPresent) throw new UserError(`${need} Connect it in a terminal: asm login ${account.provider}`)
    console.error([`${need} The login starts now.`, LOGIN_HELP[account.provider] ?? []].flat().join('\n'))
    await this.#login(account)
  }

  /** Repeats a login that does not succeed, until the person stops. */
  async #login(account: ModelAccount): Promise<void> {
    while (true) {
      try {
        return await account.connect()
      } catch (error) {
        if (!(error instanceof UserError)) throw error
        if (!await this.#person.confirm(`${error.message}\nTry again?`)) {
          throw new UserError(`The account "${account.provider}" is not connected, so nothing started. To continue, run the same command again.`, { cause: error })
        }
      }
    }
  }

  /** OpenCode can use a different model when this one is not available, so nothing starts without it. */
  async #requireModel(model: string, openCode: OpenCode): Promise<void> {
    if ((await openCode.models()).includes(model)) return
    const provider = ModelAccess.#providerOf(model)
    throw new UserError(`Model unavailable: ${model}\nThe account "${provider}" does not offer it. It possibly has no credit, or the name is wrong.\nNothing started. To use a different account, run: asm login ${provider}`)
  }

  static #providerOf(model: string): string {
    return model.slice(0, model.indexOf('/'))
  }
}
