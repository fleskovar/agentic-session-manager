import type { GuardrailFailure } from './guardrail.ts'

/** The content of the file of a session type. */
export interface SessionSettings {
  description: string
  /** Text for the agent, in addition to the instructions of the packages and of the project. */
  instructions?: string
  model: string
  effort?: string
  project_assets: ProjectAssets
  apm: PackageReference[]
  mcp: PackageReference[]
  permissions: PermissionRule[]
  setup: string[]
  guardrails: string[]
  opencode: Record<string, unknown>
}

export interface PermissionRule {
  action: string
  resource: string
  effect: PermissionEffect
}

export type PermissionEffect = 'allow' | 'deny' | 'ask'

/** A package reference: a short text, or the object form of apm. */
export type PackageReference = string | Record<string, unknown>

export type ProjectAssets = 'none' | 'instructions' | 'all'

export type SessionOverrides = Partial<SessionSettings>

export interface SessionType extends SessionSettings {
  readonly name: string
  /** Relative package paths in the file start from this folder. */
  readonly folder: string
}

export interface SessionResult {
  /** The exit code of OpenCode. */
  exitCode: number
  /** The guardrails that blocked the last result of the agent. */
  failures: GuardrailFailure[]
  /** The reason why the agent asked for help. */
  helpRequest?: string
  /** The last message of the agent. */
  report: string
  /** In US dollars. It is 0 when OpenCode has no price for the model. */
  cost: number
}

/** What the agent did in a session. The plugin writes it, and the tool reads it after OpenCode ends. */
export interface Activity {
  /** The last total of each OpenCode session: the main agent and each sub-agent. */
  usage: Record<string, Usage>
  /** The number of calls for each name. */
  tools: Record<string, number>
  skills: Record<string, number>
  agents: Record<string, number>
  /** The last text of the main agent. */
  report: string
}

export interface Usage {
  cost: number
  input: number
  output: number
  reasoning: number
  cacheRead: number
  cacheWrite: number
}
