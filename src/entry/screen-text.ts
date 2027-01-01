import { stripVTControlCharacters } from 'node:util'
import { replaceControlCharacters, truncateToWidth, visibleWidth, wrapTextWithAnsi } from '@earendil-works/pi-tui'
import type { Cost } from '../application/overview.ts'

const GAP = '  '
/** A longer name must not push the other columns out of the screen. */
const MAX_COLUMN = 26
const MIN_COLUMN = 4

/** The space that a view can use. */
export interface ScreenSize {
  width: number
  rows: number
}

/** The formats that all views of the cockpit use. */
export class ScreenText {
  /** An agent or a board wrote the text, so it must not control the terminal. */
  static plain(text: string): string {
    return replaceControlCharacters(stripVTControlCharacters(text)).trim()
  }

  /** The column `flexible` gets the space that the others do not need. Without sufficient space, it goes away. */
  static table(rows: readonly string[][], width: number, flexible: number): string[] {
    const cells = rows.map((row) => row.map(ScreenText.plain))
    const widths = (cells[0] ?? []).map((_, column) => Math.min(MAX_COLUMN, Math.max(...cells.map((row) => visibleWidth(row[column] ?? '')))))
    const others = widths.reduce((sum, size, column) => (column === flexible ? sum : sum + size + GAP.length), 0)
    widths[flexible] = width - others
    const isShown = (_: string, column: number) => column !== flexible || width - others >= MIN_COLUMN
    return cells.map((row) => truncateToWidth(row.map((cell, column) => ScreenText.#fit(cell, Math.max(0, widths[column] ?? 0))).filter(isShown).join(GAP), width).trimEnd())
  }

  /** Puts two lists next to each other. */
  static sideBySide(left: readonly string[], right: readonly string[], width: number): string[] {
    const half = Math.floor((width - GAP.length) / 2)
    const count = Math.max(left.length, right.length)
    return Array.from({ length: count }, (_, row) => truncateToWidth(`${ScreenText.#fit(left[row] ?? '', half)}${GAP}${right[row] ?? ''}`, width))
  }

  static wrap(text: string, width: number, maxRows: number): string[] {
    return wrapTextWithAnsi(ScreenText.plain(text), Math.max(1, width)).slice(0, maxRows)
  }

  /** Puts the texts one after the other, and breaks a line only between two of them. */
  static flow(texts: readonly string[], width: number): string[] {
    return texts.reduce<string[]>((lines, text) => {
      const line = lines.at(-1)
      const longer = line === undefined ? text : `${line} · ${text}`
      return line !== undefined && visibleWidth(longer) > width ? [...lines, text] : [...lines.slice(0, -1), longer]
    }, [])
  }

  static duration(seconds: number): string {
    const whole = Math.max(0, Math.round(seconds))
    if (whole < 60) return `${whole}s`
    const minutes = Math.floor(whole / 60)
    if (minutes < 60) return `${minutes}m`
    const hours = Math.floor(minutes / 60)
    return hours < 24 ? `${hours}h ${minutes % 60}m` : `${Math.floor(hours / 24)}d ${hours % 24}h`
  }

  /** `time` is in ISO 8601 format. */
  static since(time: string): string {
    return ScreenText.duration((Date.now() - Date.parse(time)) / 1000)
  }

  /** "+" means that a part of the work has no price. */
  static cost({ amount, isComplete }: Cost): string {
    if (amount === 0 && !isComplete) return 'no price'
    return `$${amount.toFixed(2)}${isComplete ? '' : '+'}`
  }

  static count(amount: number, noun: string): string {
    return `${amount} ${noun}${amount === 1 ? '' : 's'}`
  }

  static #fit(text: string, width: number): string {
    const cut = truncateToWidth(text, width)
    return cut + ' '.repeat(Math.max(0, width - visibleWidth(cut)))
  }
}
