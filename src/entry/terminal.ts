import { createInterface } from 'node:readline/promises'
import type { Interviewer } from '../domain/interviewer.ts'
import { UserError } from '../domain/user-error.ts'

/** Asks the questions in the terminal. */
export class Terminal implements Interviewer {
  readonly #input: NodeJS.ReadableStream
  readonly #output: NodeJS.WritableStream
  readonly #isInteractive: boolean

  /** The questions go to stderr, so that a program can read stdout. */
  constructor(input: NodeJS.ReadableStream = process.stdin, output: NodeJS.WritableStream = process.stderr, isInteractive = process.stdin.isTTY ?? false) {
    this.#input = input
    this.#output = output
    this.#isInteractive = isInteractive
  }

  async ask(question: string, suggestion: string): Promise<string> {
    if (!this.#isInteractive) {
      if (suggestion) return suggestion
      throw new UserError(`${question}: the tool found no answer, and no terminal is available. Use --test-command "<command>".`)
    }
    const prompt = suggestion ? `${question} [${suggestion}]: ` : `${question}: `
    let answer = ''
    while (!answer) answer = (await this.#read(prompt)) || suggestion
    return answer
  }

  /** Accepts the number or the text of a choice. */
  async choose(question: string, choices: string[]): Promise<string> {
    if (!this.#isInteractive) throw new UserError(`${question}: no terminal is available for the answer. Available: ${choices.join(', ')}.`)
    choices.forEach((choice, index) => this.#output.write(`${String(index + 1).padStart(3)}  ${choice}\n`))
    let selected: string | undefined
    while (selected === undefined) {
      const answer = await this.#read(`${question}: `)
      selected = choices.find((choice, index) => answer === choice || answer === String(index + 1))
    }
    return selected
  }

  async confirm(question: string): Promise<boolean> {
    if (!this.#isInteractive) throw new UserError(`${question}\nNo terminal is available for the answer. Use --yes to agree.`)
    return /^y(es)?$/i.test(await this.#read(`${question} [y/N] `))
  }

  /** Each question has its own reader, because OpenCode needs the terminal later. */
  async #read(prompt: string): Promise<string> {
    const reader = createInterface({ input: this.#input, output: this.#output })
    try {
      return await new Promise<string>((resolve, reject) => {
        reader.once('close', () => reject(new UserError('No answer. The command stopped.')))
        reader.question(prompt).then((answer) => resolve(answer.trim()), reject)
      })
    } finally {
      reader.close()
    }
  }
}
