import type { PermissionEffect, PermissionRule } from './session.ts'

/** The rules of a session type. The last rule that matches decides. */
export class PermissionRules {
  readonly #rules: readonly PermissionRule[]

  constructor(rules: readonly PermissionRule[]) {
    this.#rules = rules
  }

  /** Nothing when no rule matches. */
  effectFor(action: string, resource: string): PermissionEffect | undefined {
    return this.#rules.findLast((rule) => this.#matches(rule.action, action) && this.#matches(rule.resource, resource))?.effect
  }

  /** As OpenCode: "*" is any text, "?" is one character, and " *" at the end also matches the text without arguments. */
  #matches(pattern: string, text: string): boolean {
    const expression = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.').replace(/ \.\*$/, '( .*)?')
    return new RegExp(`^${expression}$`, 's').test(text)
  }
}
