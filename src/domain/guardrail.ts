export type Hook = 'start' | 'stop' | 'before-tool' | 'after-tool'

export type GuardrailEvent = StartEvent | StopEvent | ToolEvent

/** Before the agent starts. Record the first state here. A block or an error stops the start. */
export interface StartEvent {
  hook: 'start'
}

/** The agent is ready to finish. A block sends the reason to the agent, and the agent continues. */
export interface StopEvent {
  hook: 'stop'
}

/** Before the call, a block prevents it. After the call, a block adds the reason to the result that the agent reads. */
export interface ToolEvent {
  hook: 'before-tool' | 'after-tool'
  tool: string
  input: unknown
}

export type GuardrailResult = Allowed | Blocked

export type GuardrailAnswer = GuardrailResult | Promise<GuardrailResult>

export interface Allowed {
  verdict: 'allow'
}

export interface Blocked {
  verdict: 'block'
  reason: string
}

export interface CommandResult {
  code: number
  output: string
  timedOut: boolean
}

export interface CommandOptions {
  timeoutSeconds?: number
  input?: string
  env?: Record<string, string>
}

export type RunCommand = (command: string, options?: CommandOptions) => Promise<CommandResult>

export interface GuardrailContext {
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
  readonly run: RunCommand
}

/** The default export of a guardrail.ts file. */
export type Guardrail = (event: GuardrailEvent, context: GuardrailContext) => GuardrailAnswer

/** A guardrail with its settings, as JSON. The OpenCode plugin reads it from the session folder. */
export interface GuardrailSettings {
  name: string
  /** The name of a built-in guardrail, or the absolute path of a TypeScript file. */
  use: string
  hooks: Hook[]
  /** The tools that start a before-tool or after-tool guardrail. Without a list, all tools do. */
  onlyTools?: string[]
  maxBlocks: number
  options: Record<string, unknown>
}

export interface EngineSettings {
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

/** The tool checks the options of a built-in guardrail when it reads guardrail.yml, so this cast is safe there. */
export function checkedOptions<Options>(options: GuardrailContext['options']): Options {
  return options as Options
}

export interface GuardrailDefinition extends GuardrailSettings {
  description: string
  dependencies: GuardrailDependencies
}

/** The packages that a guardrail needs. */
export interface GuardrailDependencies {
  python: string[]
  npm: string[]
}

export interface GuardrailChanges {
  enable: readonly string[]
  disable: readonly string[]
}

export interface GuardrailFailure {
  name: string
  reason: string
}

/** The result that the tool reads after OpenCode ends. */
export interface EngineOutcome {
  /** False when the agent finished before the stop guardrails could run. */
  checked: boolean
  failures: GuardrailFailure[]
  counts: Record<string, VerdictCounts>
  /** The reason why the agent cannot do the task. */
  helpRequest?: string
}

/** How often a guardrail gave each verdict. */
export interface VerdictCounts {
  allow: number
  block: number
}
