import type { Person } from '../domain/interviewer.ts'
import { SessionModels } from '../domain/session-models.ts'
import type { SessionType } from '../domain/session.ts'
import { UserError } from '../domain/user-error.ts'
import type { Route } from '../domain/worker.ts'
import { prepareDatabase } from '../infrastructure/opencode/database.ts'
import { ClaudeAccount, ModelAccount } from '../infrastructure/opencode/model-account.ts'
import { OpenCode } from '../infrastructure/opencode/open-code.ts'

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

  /** Connects each missing account. Without a person, it stops with the command that connects the account. */
  async prepare(): Promise<void> {
    if (this.#models.length === 0) return
    await prepareDatabase(OpenCode.path, OpenCode.version)
    const openCode = new OpenCode(this.#usesSubscription ? ClaudeAccount.withoutApiKey(process.env) : process.env)
    // Both lists take about one second, so OpenCode makes them at the same time.
    await Promise.all([openCode.connectedProviders(), openCode.models()])
    for (const model of this.#models) await this.#connect(model, ModelAccount.for(ModelAccess.#providerOf(model), openCode))
    await this.#checkModels(await openCode.models())
  }

  /** Removes ANTHROPIC_API_KEY for each program that this program starts, if the session uses the Claude subscription. */
  share(): void {
    if (!this.#usesSubscription || !process.env.ANTHROPIC_API_KEY) return
    console.error('This session does not use ANTHROPIC_API_KEY, because its Claude models use your subscription.')
    delete process.env.ANTHROPIC_API_KEY
  }

  async #connect(model: string, account: ModelAccount): Promise<void> {
    if (await account.isConnected()) return
    const need = `The model ${model} needs the account "${account.provider}".`
    if (!this.#person.isPresent) throw new UserError(`${need} Connect it in a terminal: agent login ${account.provider}`)
    console.error(`${need} The login starts now.`)
    await account.connect()
  }

  /** The list of OpenCode can be incomplete, so the person decides. */
  async #checkModels(offered: string[]): Promise<void> {
    for (const model of this.#models.filter((name) => !offered.includes(name))) {
      const problem = `The account "${ModelAccess.#providerOf(model)}" does not offer the model ${model}. It possibly has no credit, or the name is wrong.`
      if (!this.#person.isPresent) console.error(`Warning: ${problem}`)
      else if (!await this.#person.confirm(`${problem}\nStart anyway?`)) throw new UserError(`To use a different account: agent login ${ModelAccess.#providerOf(model)}`)
    }
  }

  static #providerOf(model: string): string {
    return model.slice(0, model.indexOf('/'))
  }
}
