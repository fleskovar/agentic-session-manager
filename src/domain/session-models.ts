import type { SessionType } from './session.ts'

/** The settings of each agent in the "opencode" section. `loadSessionType` checks the form of "model". */
export type AgentSettings = Record<string, Partial<Pick<SessionType, 'model'>>>

/** The models of a session type: its own model and the models of its sub-agents. */
export class SessionModels {
  readonly #sessionType: SessionType

  constructor(sessionType: SessionType) {
    this.#sessionType = sessionType
  }

  /** The model with its effort, in the form of OpenCode. */
  reference(): string {
    const { model, effort } = this.#sessionType
    return effort ? `${model}#${effort}` : model
  }

  agents(): AgentSettings {
    return (this.#sessionType.opencode.agents ?? {}) as AgentSettings
  }

  /** The providers that the session can use. */
  providers(): string[] {
    return [...new Set(this.#models().map((model) => model.slice(0, model.indexOf('/'))))]
  }

  /** The models whose provider the session type does not define itself. A defined provider has its key in the file. */
  needAccount(): string[] {
    const defined = Object.keys(this.#sessionType.opencode.providers ?? {})
    return this.#models().filter((model) => !defined.some((provider) => model.startsWith(`${provider}/`)))
  }

  /** Each model one time, without its effort. */
  #models(): string[] {
    // The agent "build" is the main agent, and it always uses the model of the session.
    const { build, ...subAgents } = this.agents()
    // The command /mode can select "auto" at any time, so the approval model always counts.
    const { model: ownModel, synopsisModel = ownModel, approvalModel = ownModel } = this.#sessionType
    const models = [...Object.values(subAgents).flatMap(({ model }) => model ?? []), ownModel, synopsisModel, approvalModel]
    return [...new Set(models.map((model) => model.replace(/#.*$/, '')))]
  }
}
