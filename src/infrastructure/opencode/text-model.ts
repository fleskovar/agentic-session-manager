const TIMEOUT_MS = 30_000

export interface ModelReference {
  providerID: string
  id: string
  /** The effort. */
  variant?: string
}

export interface TextRequest {
  model: ModelReference
  prompt: string
}

export interface RequestLimits {
  signal: AbortSignal
}

export interface GeneratedText {
  text: string
}

/** One request to a model, with no conversation. */
export type GenerateText = (request: TextRequest, limits: RequestLimits) => Promise<GeneratedText>

/** Asks one model for a text, with no conversation and a limit of 30 seconds. */
export class TextModel {
  readonly #model: ModelReference
  readonly #generate: GenerateText

  /** `model` has the form provider/model or provider/model#effort. The name of a model can contain "/". */
  constructor(model: string, generate: GenerateText) {
    this.#model = TextModel.referenceOf(model)
    this.#generate = generate
  }

  static referenceOf(model: string): ModelReference {
    const [name = '', variant] = model.split('#')
    const separator = name.indexOf('/')
    return { providerID: name.slice(0, separator), id: name.slice(separator + 1), ...(variant ? { variant } : {}) }
  }

  /** Returns one line, or nothing when the model gives no text. */
  async ask(prompt: string): Promise<string | undefined> {
    try {
      const { text } = await this.#generate({ model: this.#model, prompt }, { signal: AbortSignal.timeout(TIMEOUT_MS) })
      return text.replace(/\s+/g, ' ').trim() || undefined
    } catch {
      // The interface of OpenCode uses the terminal, so a message here would damage it. Each caller handles an absent text.
      return undefined
    }
  }
}
