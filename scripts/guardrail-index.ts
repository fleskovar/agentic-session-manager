import { writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { z } from 'zod'
import type { GuardrailDefinition, Hook } from '../src/domain/guardrail.ts'
import type { BuiltInGuardrail } from '../src/infrastructure/guardrails/built-in-guardrail.ts'
import { GuardrailCatalog } from '../src/infrastructure/guardrails/guardrail-catalog.ts'
import { BUILT_IN } from '../src/infrastructure/guardrails/registry.ts'
import { Templates } from '../src/infrastructure/templates.ts'

const ROOT = join(import.meta.dirname, '..')
const TEMPLATES = join(ROOT, 'templates')

const MOMENTS: Record<Hook, string> = {
  start: 'before the agent starts',
  'before-tool': 'before a tool call',
  'after-tool': 'after a tool call',
  stop: 'when the agent wants to finish',
}

/** The event of Claude Code for each hook. */
const CLAUDE_EVENTS: Record<Hook, string> = {
  start: '`UserPromptSubmit`, before the first message of a conversation',
  'before-tool': '`PreToolUse`',
  'after-tool': '`PostToolUse` and `PostToolUseFailure`',
  stop: '`Stop`, after each answer',
}

type Schema = z.core.JSONSchema.BaseSchema

/** Writes the list of all guardrails that come with the tool. The descriptions come from the code and from the templates. */
export class GuardrailIndex {
  static readonly file = join(ROOT, 'docs/guardrails.md')
  readonly #builtIn: Record<string, BuiltInGuardrail>

  constructor(builtIn = BUILT_IN) {
    this.#builtIn = builtIn
  }

  write(): void {
    writeFileSync(GuardrailIndex.file, this.text())
  }

  text(): string {
    const checks = Object.entries(this.#builtIn).map(([name, guardrail]) => this.#check(name, guardrail))
    const overview = Object.entries(this.#builtIn).map(([name, { options }]) => [`[\`${name}\`](#${name})`, this.#description(name, z.toJSONSchema(options, { io: 'input' }))])
    const hooks = (Object.keys(MOMENTS) as Hook[]).map((hook) => [`\`${hook}\``, MOMENTS[hook], CLAUDE_EVENTS[hook]])
    const catalog = new GuardrailCatalog(TEMPLATES)
    const readyMade = catalog.load(catalog.names()).map((guardrail) => this.#readyMade(guardrail))
    return `<!-- "npm run docs" writes this file from the code. Do not edit it. -->

# Guardrail index

All guardrails that come with the tool. [Guardrails](features/guardrails.md) explains how they control an agent. You can also write your own check in TypeScript.

## Hooks

The key \`on\` in \`guardrail.yml\` selects the hooks. All guardrails work in OpenCode and in Claude Code.

${this.#table(['Hook', 'The guardrail runs', 'Event in Claude Code'], hooks)}

[Guardrails in Claude Code](features/claude-code/guardrails.md) has the details.

## Built-in checks

${this.#table(['Name', 'Description'], overview)}

To use a check, add it to the key \`guardrails\` of a session type. You can use one check more than one time, with a different \`name\` and different \`options\`:

\`\`\`yaml
guardrails:
  - { use: command, name: tests-web, options: { run: npm test --prefix web } }
  - { use: command, name: lint-web, options: { run: npm run lint --prefix web } }
\`\`\`

To share the settings between session types, write them in \`.asm/guardrails/<name>/guardrail.yml\`, and add \`<name>\` to \`guardrails\`. [Options in a session type](features/guardrails/session-options.md) explains the two forms. [Built-in checks](features/guardrails/built-in-checks.md) has examples and limits.

${checks.join('\n\n')}

## Ready-made guardrails

The tool copies these guardrails into your project with the session types that use them. You can then change your copy.

${this.#table(['Name', 'Description', 'Check', 'Session types'], readyMade)}
`
  }

  #check(name: string, { options, hooks }: BuiltInGuardrail): string {
    const schema = z.toJSONSchema(options, { io: 'input' })
    const moments = hooks ? `Runs ${new Intl.ListFormat('en').format(hooks.map((hook) => MOMENTS[hook]))}.` : 'Runs at the moment that you select with the key `on`. The default is `stop`: when the agent wants to finish.'
    const rows = this.#options(name, schema)
    return [`### \`${name}\``, this.#description(name, schema), moments, ...(rows.length > 0 ? [this.#table(['Option', 'Value', 'Description'], rows)] : [])].join('\n\n')
  }

  /** One row for each option. An option in a group has the name of the group before it, for example "duplicates.threshold". */
  #options(guardrail: string, { properties = {}, required = [] }: Schema, group = ''): string[][] {
    return Object.entries(properties).flatMap(([key, value]) => {
      const schema = value as Schema
      const name = `${group}${key}`
      const row = [`\`${name}\`${required.includes(key) ? ' (required)' : ''}`, this.#value(schema), this.#description(`${guardrail}, option ${name}`, schema)]
      return [row, ...this.#options(guardrail, schema, `${name}.`)]
    })
  }

  #value({ type, enum: values }: Schema): string {
    if (values) return values.map((value) => `\`${value}\``).join(' or ')
    const names: Record<string, string> = { string: 'text', integer: 'whole number', array: 'list', object: 'group' }
    return names[String(type)] ?? String(type)
  }

  #readyMade({ name, description, use }: GuardrailDefinition): string[] {
    if (!description) throw new Error(`The ready-made guardrail ${name} has no description. Write the key "description" in its guardrail.yml.`)
    const users = new Templates().sessionTypes().filter(({ guardrails, flavors }) => [guardrails, ...Object.values(flavors).map((flavor) => flavor.guardrails)].flat().some((reference) => GuardrailCatalog.toUse(reference).use === name))
    const source = relative(join(GuardrailIndex.file, '..'), join(TEMPLATES, '.asm/guardrails', name, 'guardrail.yml'))
    return [`[\`${name}\`](${source})`, description, `\`${use}\``, users.map((type) => `\`${type.name}\``).sort().join(', ')]
  }

  #description(name: string, { description }: Schema): string {
    if (!description) throw new Error(`The guardrail ${name} has no description. Add .describe("...") to its schema in src/infrastructure/guardrails/.`)
    return description
  }

  #table(header: string[], rows: string[][]): string {
    const line = (cells: string[]) => `| ${cells.map((cell) => cell.replaceAll('|', '\\|')).join(' | ')} |`
    return [line(header), line(header.map(() => '---')), ...rows.map(line)].join('\n')
  }
}

if (import.meta.main) new GuardrailIndex().write()
