import type { PermissionMode } from './control.ts'
import type { PermissionEffect, PermissionRule } from './session.ts'

/** A tool call that OpenCode wants to approve. */
export interface PermissionCall {
  /** For example "edit", "shell" or "<server>_<tool>". */
  action: string
  /** For example the paths, or each part of a shell command. */
  resources: readonly string[]
  /** The result of OpenCode. "allow" means that a person selected "Always allow" for this call. */
  effect: PermissionEffect
  /** The name and the input of the tool, for a judgement. */
  metadata?: Record<string, unknown>
}

/** "judge": the model of `approval_model` decides. */
export type ModeDecision = PermissionEffect | 'judge'

/** The strictest decision for a part of a call is the decision for the call. */
const STRICTEST_FIRST = ['deny', 'ask', 'judge'] as const

/** A session type can replace these rules. */
const ENV_FILES: PermissionRule[] = [
  { action: 'read', resource: '*.env', effect: 'ask' },
  { action: 'read', resource: '*.env.*', effect: 'ask' },
  { action: 'read', resource: '*.env.example', effect: 'allow' },
]

/** OpenCode has the separate action "external_directory" for a file outside the project. A sub-agent has the same mode. */
const SAFE_ACTIONS = ['read', 'glob', 'grep', 'skill', 'subagent', 'question']

const READ_COMMAND = /^(ls|pwd|head|tail|wc|git (status|log|diff|show|blame|rev-parse|branch --show-current))( |$)/
/** No other character, so a command cannot redirect, substitute, or match more files than its text shows. */
const PLAIN_TEXT = /^[\w ./:=@^~,%+-]+$/
/** An absolute path, the home folder, a parent folder, a file .env, or an option of git that writes or runs a program. */
const UNSAFE_ARGUMENT = /[ :=][/~]|[ :=/]\.\.(\/| |$)|\.env\b| --(ou|ext)/

/** The table of the permission modes. */
export class ModeRules {
  readonly #rules: PermissionRule[]

  constructor(rules: readonly PermissionRule[]) {
    this.#rules = [...ENV_FILES, ...rules]
  }

  decide(mode: PermissionMode, { action, resources, effect }: PermissionCall): ModeDecision {
    if (mode === 'plan' && action === 'edit') return 'deny'
    if (effect === 'allow') return 'allow'
    const decisions = (resources.length > 0 ? resources : ['*']).map((resource) => this.#ruleFor(action, resource) ?? this.#decideWithoutRule(mode, action, resource))
    return STRICTEST_FIRST.find((decision) => decisions.includes(decision)) ?? 'allow'
  }

  /** The last rule that matches decides. */
  #ruleFor(action: string, resource: string): PermissionEffect | undefined {
    return this.#rules.findLast((rule) => this.#matches(rule.action, action) && this.#matches(rule.resource, resource))?.effect
  }

  #decideWithoutRule(mode: PermissionMode, action: string, resource: string): ModeDecision {
    if (mode === 'allow_all' || SAFE_ACTIONS.includes(action)) return 'allow'
    if ((mode === 'accept_edits' || mode === 'auto') && action === 'edit') return 'allow'
    if ((mode === 'plan' || mode === 'auto') && action === 'shell' && this.#onlyReads(resource)) return 'allow'
    if (mode === 'plan') return 'deny'
    return mode === 'auto' ? 'judge' : 'ask'
  }

  #onlyReads(command: string): boolean {
    return READ_COMMAND.test(command) && PLAIN_TEXT.test(command) && !UNSAFE_ARGUMENT.test(command)
  }

  /** As OpenCode: "*" is any text, "?" is one character, and " *" at the end also matches the text without arguments. */
  #matches(pattern: string, text: string): boolean {
    const expression = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.').replace(/ \.\*$/, '( .*)?')
    return new RegExp(`^${expression}$`, 's').test(text)
  }
}
