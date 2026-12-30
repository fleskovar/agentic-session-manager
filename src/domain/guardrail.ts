export type Hook = 'start' | 'stop' | 'before-tool' | 'after-tool'

/** A moment in a session when guardrails run. */
export abstract class GuardrailEvent {
  abstract readonly hook: Hook

  /** True when this event starts the guardrail. */
  starts(guardrail: GuardrailSettings): boolean {
    return guardrail.hooks.includes(this.hook)
  }
}

/** Before the agent starts. Record the first state here. A block or an error stops the start. */
export class StartEvent extends GuardrailEvent {
  readonly hook = 'start'
}

/** The agent is ready to finish. A block sends the reason to the agent, and the agent continues. */
export class StopEvent extends GuardrailEvent {
  readonly hook = 'stop'
}

/** Before the call, a block prevents it. After the call, a block adds the reason to the result that the agent reads. */
export class ToolEvent extends GuardrailEvent {
  readonly hook: 'before-tool' | 'after-tool'
  readonly tool: string
  readonly input: unknown

  constructor(hook: 'before-tool' | 'after-tool', tool: string, input: unknown) {
    super()
    this.hook = hook
    this.tool = tool
    this.input = input
  }

  override starts(guardrail: GuardrailSettings): boolean {
    return super.starts(guardrail) && (guardrail.onlyTools?.includes(this.tool) ?? true)
  }
}

export type Verdict = 'allow' | 'block'

export interface GuardrailResult {
  verdict: Verdict
}

export interface Allowed extends GuardrailResult {
  verdict: 'allow'
}

export interface Blocked extends GuardrailResult {
  verdict: 'block'
  reason: string
}

export type GuardrailAnswer = GuardrailResult | Promise<GuardrailResult>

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
  /** The lowest number runs first on each hook. A guardrail does not run after a failure with a lower number. The default is 0. */
  priority?: number
  options: Record<string, unknown>
}

/** Restores the files first, so that the other guardrails check the restored files. */
export const PROTECTED_FILES = 'protected-files'

export function priorityOf({ priority = 0 }: GuardrailSettings): number {
  return priority
}

/** The order in which the guardrails of a hook run. */
export function inRunningOrder<Settings extends GuardrailSettings>(guardrails: readonly Settings[]): Settings[] {
  const isProtection = ({ use }: Settings) => Number(use === PROTECTED_FILES)
  return guardrails.toSorted((a, b) => isProtection(b) - isProtection(a) || priorityOf(a) - priorityOf(b))
}

export interface EngineSettings {
  project: string
  tools: Record<string, string>
  guardrails: GuardrailSettings[]
  /** For one guardrail, in milliseconds. Without it, a guardrail can run without an end. */
  timeLimit?: number
}

export const ALLOW: Allowed = { verdict: 'allow' }

export function block(reason: string): Blocked {
  return { verdict: 'block', reason }
}

export function isBlocked(result: GuardrailResult): result is Blocked {
  return result.verdict === 'block'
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

/** One use of a guardrail in a session. */
export interface GuardrailUse {
  /** A folder in .asm/guardrails, or a built-in check. */
  use: string
  /** The name in the results and in "--guardrails-disable". The default is the value of "use". */
  name: string
  /** Each option replaces the same option of guardrail.yml. */
  options: Record<string, unknown>
  /** Replaces the priority of guardrail.yml. */
  priority?: number
}

/** An entry of the key "guardrails": the name of a guardrail, or the object form. */
export type GuardrailReference = string | GuardrailUse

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
}

/** How often a guardrail gave each verdict. */
export interface VerdictCounts {
  allow: number
  block: number
}
