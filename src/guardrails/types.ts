export type Hook = 'start' | 'stop' | 'before-tool' | 'after-tool'

export type GuardrailEvent =
  /** Before the agent starts. Record the first state here. A block or an error stops the start. */
  | { hook: 'start' }
  /** The agent is ready to finish. A block sends the reason to the agent, and the agent continues. */
  | { hook: 'stop' }
  /** A block prevents the tool call. */
  | { hook: 'before-tool'; tool: string; input: unknown }
  /** The tool call is complete. A block adds the reason to the result that the agent reads. */
  | { hook: 'after-tool'; tool: string; input: unknown }

export type GuardrailResult = { verdict: 'allow' } | { verdict: 'block'; reason: string }

export type CommandResult = { code: number; output: string; timedOut: boolean }

export type CommandOptions = { timeoutSeconds?: number; input?: string; env?: Record<string, string> }

export type GuardrailContext = {
  /** The folder where the agent works. */
  readonly project: string
  readonly options: Readonly<Record<string, unknown>>
  /** Values that stay available until the session ends. They must be JSON values. */
  readonly state: Record<string, unknown>
  /** A folder for the files of this guardrail. The tool deletes it when the session ends. */
  readonly folder: string
  /** The commands from "tools" in config.yml. */
  readonly tools: Readonly<Record<string, string>>
  /** Runs a shell command in the project folder. */
  readonly run: (command: string, options?: CommandOptions) => Promise<CommandResult>
}

/** The default export of a guardrail.ts file. */
export type Guardrail = (event: GuardrailEvent, context: GuardrailContext) => GuardrailResult | Promise<GuardrailResult>

/** A guardrail with its settings, as JSON. The OpenCode plugin reads it from the session folder. */
export type GuardrailSettings = {
  name: string
  /** The name of a built-in guardrail, or the absolute path of a TypeScript file. */
  use: string
  hooks: Hook[]
  /** The tools that start a before-tool or after-tool guardrail. Without a list, all tools do. */
  onlyTools?: string[]
  maxBlocks: number
  options: Record<string, unknown>
}

export type EngineSettings = {
  project: string
  /** With this setting, the agent can end the session with a request for help. */
  canAskForHelp: boolean
  tools: Record<string, string>
  guardrails: GuardrailSettings[]
}

export const ALLOW: GuardrailResult = { verdict: 'allow' }

export function block(reason: string): GuardrailResult {
  return { verdict: 'block', reason }
}
