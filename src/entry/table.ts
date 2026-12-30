import { inRunningOrder, priorityOf, type GuardrailDefinition, type GuardrailSettings, type Hook } from '../domain/guardrail.ts'

const HOOKS: Hook[] = ['start', 'before-tool', 'after-tool', 'stop']

/** Text in columns for a person. */
export class Table {
  readonly #rows: string[][]

  constructor(rows: string[][]) {
    this.#rows = rows
  }

  /** One line for each hook of a guardrail, because a priority compares only the guardrails of one hook. */
  static ofGuardrails(guardrails: readonly GuardrailDefinition[]): Table {
    const ordered = inRunningOrder(guardrails)
    return new Table(HOOKS.flatMap((hook) => ordered
      .filter(({ hooks }) => hooks.includes(hook))
      .map((guardrail) => [guardrail.name, Table.#hookText(hook, guardrail), guardrail.description])))
  }

  static #hookText(hook: Hook, guardrail: GuardrailSettings): string {
    const priority = priorityOf(guardrail)
    return priority === 0 ? hook : `${hook} (priority ${priority})`
  }

  print(indent = ''): void {
    const widths = this.#rows.reduce<number[]>((all, row) => row.map((cell, column) => Math.max(all[column] ?? 0, cell.length)), [])
    for (const row of this.#rows) console.log(indent + row.map((cell, column) => cell.padEnd(widths[column] ?? 0)).join('  ').trimEnd())
  }
}
