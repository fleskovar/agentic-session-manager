import { spawn, spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { until } from './background-worker.ts'

export const NO_PYTHON = spawnSync('python3', ['-I', '-c', 'import pty']).status !== 0 && 'python3 is not in the PATH'

/** A sequence that moves the cursor or deletes text, one that does neither, or one character. */
const PART = /\x1b\[([0-9;?<>=]*)([@-~])|\x1b[\]_PX^][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[()][0-9A-B]|\x1b.|[^]/gu

/** The text that a person sees in a terminal. It knows only the sequences that the programs in the tests use. */
class Screen {
  #lines: string[][] = []
  #row = 0
  #column = 0
  #rest = ''
  /** The normal screen, while a program uses the full screen. */
  #normal: [lines: string[][], row: number, column: number] = [[], 0, 0]

  write(text: string): void {
    const all = this.#rest + text
    // A sequence can come in two parts.
    const cut = /\x1b(?:\[[0-9;?<>=]*|[\]_PX^][^\x07\x1b]*\x1b?)?$/.exec(all)?.index ?? all.length
    this.#rest = all.slice(cut)
    for (const [part, parameters = '', command] of all.slice(0, cut).matchAll(PART)) {
      if (command) this.#control(command, parameters)
      else if (part === '\r') this.#column = 0
      else if (part === '\n') this.#row += 1
      else if (part === '\b') this.#column = Math.max(0, this.#column - 1)
      else if (part >= ' ') this.#print(part)
    }
  }

  text(): string {
    return Array.from(this.#lines, (line) => Array.from(line ?? [], (character) => character ?? ' ').join('').trimEnd()).join('\n').trimEnd()
  }

  #print(character: string): void {
    const line = (this.#lines[this.#row] ??= [])
    line[this.#column] = character
    this.#column += 1
  }

  #control(command: string, parameters: string): void {
    const [first = 0, second = 0] = parameters.split(';').map(Number)
    const count = first || 1
    switch (command) {
      case 'A': this.#row = Math.max(0, this.#row - count); break
      case 'B': this.#row += count; break
      case 'C': this.#column += count; break
      case 'D': this.#column = Math.max(0, this.#column - count); break
      case 'G': this.#column = count - 1; break
      case 'H': case 'f': [this.#row, this.#column] = [count - 1, (second || 1) - 1]; break
      case 'J': if (first >= 2) this.#lines = []; else this.#lines.length = Math.min(this.#lines.length, this.#row + 1); break
      case 'K': if (first === 2) this.#lines[this.#row] = []; else this.#lines[this.#row]?.splice(this.#column); break
      case 'h': if (parameters === '?1049') [this.#normal, this.#lines] = [[this.#lines, this.#row, this.#column], []]; break
      case 'l': if (parameters === '?1049') [this.#lines, this.#row, this.#column] = this.#normal; break
    }
  }
}

/** Starts a program in a terminal of this size. */
export function openTerminal(command: string[], options: { cwd: string; env: Record<string, string>; size?: [columns: number, rows: number] }) {
  const [columns, rows] = options.size ?? [120, 30]
  const driver = spawn('python3', ['-I', join(import.meta.dirname, 'terminal.py'), String(columns), String(rows), ...command], { cwd: options.cwd, env: { ...process.env, ...options.env }, stdio: ['pipe', 'pipe', 'inherit'] })
  const screen = new Screen()
  let exitCode: number | undefined
  let pending = ''
  driver.stdout.on('data', (data: Buffer) => {
    const lines = (pending + data.toString()).split('\n')
    pending = lines.pop() ?? ''
    for (const line of lines) {
      const { text, exit } = JSON.parse(line) as { text?: string; exit?: number }
      if (text !== undefined) screen.write(text)
      if (exit !== undefined) exitCode = exit
    }
  })
  const send = (request: object) => { driver.stdin.write(`${JSON.stringify(request)}\n`) }
  return {
    press: (keys: string) => send({ keys }),
    resize: (...size: [columns: number, rows: number]) => send({ size }),
    text: () => screen.text(),
    /** Waits until the screen shows the text, and returns the screen. */
    shows: async (pattern: RegExp) => {
      try {
        return await until(`the screen shows ${pattern}`, () => pattern.test(screen.text()) && screen.text())
      } catch (error) {
        throw new Error(`${error instanceof Error ? error.message : error}\n${screen.text()}`, { cause: error })
      }
    },
    exit: () => until('the program ends', () => exitCode !== undefined && { code: exitCode }),
    close: () => { driver.kill() },
  }
}
