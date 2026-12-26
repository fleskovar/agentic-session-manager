import type { SessionLayer, SessionType } from './session.ts'
import { UserError } from './user-error.ts'

const SEPARATOR = '+'

/** Names a session type and the flavors to add to it, for example "developer+csharp+game-dev". */
export class SessionReference {
  readonly type: string
  /** In the order in which the tool adds them. */
  readonly flavors: string[]

  constructor(text: string) {
    const [type = '', ...flavors] = text.split(SEPARATOR)
    this.type = type
    this.flavors = this.#unique(flavors)
  }

  /** Adds the settings of each selected flavor to the base settings. The last permission rule that matches decides. */
  addFlavors(sessionType: SessionType): SessionType {
    const layers = [sessionType, ...this.flavors.map((name) => this.#findFlavor(sessionType, name))]
    return {
      ...sessionType,
      reference: this,
      instructions: layers.flatMap(({ instructions }) => instructions ?? []).join('\n') || undefined,
      apm: this.#unique(layers.flatMap(({ apm }) => apm)),
      apm_commands: this.#unique(layers.flatMap(({ apm_commands }) => apm_commands)),
      mcp: this.#unique(layers.flatMap(({ mcp }) => mcp)),
      permissions: layers.flatMap(({ permissions }) => permissions),
      setup: layers.flatMap(({ setup }) => setup),
      guardrails: this.#unique(layers.flatMap(({ guardrails }) => guardrails)),
    }
  }

  /** For example "python-developer" for "developer+python". */
  workerName(): string {
    return [...this.flavors, this.type].join('-')
  }

  toString(): string {
    return [this.type, ...this.flavors].join(SEPARATOR)
  }

  #findFlavor({ name, flavors }: SessionType, flavor: string): SessionLayer {
    const layer = Object.hasOwn(flavors, flavor) ? flavors[flavor] : undefined
    if (!layer) throw new UserError(`The session type "${name}" has no flavor "${flavor}". Available: ${Object.keys(flavors).join(', ') || 'none'}.`)
    return layer
  }

  #unique<Item>(items: Item[]): Item[] {
    return [...new Set(items)]
  }
}
