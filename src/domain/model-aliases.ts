import type { ProjectConfig } from './project.ts'
import type { SessionOverrides } from './session.ts'
import type { AgentSettings } from './session-models.ts'
import { UserError } from './user-error.ts'
import type { Route } from './worker.ts'

/** The names that a project gives to its models, from .asm/models.yml. */
export class ModelAliases {
  /** Alias to provider/model or provider/model#effort. */
  readonly #models: Record<string, string>

  constructor(models: Record<string, string>) {
    this.#models = models
  }

  /** Replaces each alias in the settings of `file` with its model. An effort in the settings has priority over the effort of the alias. */
  applyTo<Settings extends SessionOverrides>(settings: Settings, file: string): Settings {
    return { ...settings, ...this.#mainModel(settings, file), ...this.#subAgentModels(settings, file) }
  }

  applyToProject(config: ProjectConfig, file: string): ProjectConfig {
    const { synopsis_model, approval_model } = config
    return {
      ...config,
      ...(synopsis_model === undefined ? {} : { synopsis_model: this.#modelOf(synopsis_model, 'synopsis_model', file) }),
      ...(approval_model === undefined ? {} : { approval_model: this.#modelOf(approval_model, 'approval_model', file) }),
    }
  }

  applyToRoutes(route: Route[], file: string): Route[] {
    return route.map(({ when, set }) => ({ when, set: this.applyTo(set, file) }))
  }

  /** The result has only the keys that change. An undefined value would replace the value of the session type. */
  #mainModel(settings: SessionOverrides, file: string): SessionOverrides {
    if (settings.model === undefined) return {}
    const [model, aliasEffort] = this.#modelOf(settings.model, 'model', file).split('#')
    const effort = settings.effort ?? aliasEffort
    return { model, ...(effort === undefined ? {} : { effort }) }
  }

  #subAgentModels({ opencode }: SessionOverrides, file: string): SessionOverrides {
    if (!opencode?.agents) return {}
    const agents = Object.entries(opencode.agents as AgentSettings).map(([name, agent]) => {
      const model = agent.model === undefined ? {} : { model: this.#modelOf(agent.model, `opencode.agents.${name}.model`, file) }
      return [name, { ...agent, ...model }] as const
    })
    return { opencode: { ...opencode, agents: Object.fromEntries(agents) } }
  }

  /** A text with "/" is a model, and it stays the same. */
  #modelOf(name: string, key: string, file: string): string {
    if (name.includes('/')) return name
    const model = Object.hasOwn(this.#models, name) ? this.#models[name] : undefined
    if (model !== undefined) return model
    const available = Object.keys(this.#models).join(', ') || 'none'
    const form = key === 'model' ? 'provider/model' : 'provider/model#effort'
    throw new UserError(`${file} is not valid:\n  ${key}: "${name}" is not an alias of .asm/models.yml. Available: ${available}. You can also use the form ${form}.`)
  }
}
