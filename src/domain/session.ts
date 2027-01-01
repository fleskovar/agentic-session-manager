import type { Autonomy, PermissionMode } from './control.ts'
import type { Declaration } from './declaration.ts'
import type { GuardrailFailure, GuardrailReference } from './guardrail.ts'
import type { SessionReference } from './session-reference.ts'

/** The settings that the base of a session type and each of its flavors can have. */
export interface SessionLayer {
  description: string
  /** Text for the agent, in addition to the instructions of the packages and of the project. */
  instructions?: string
  apm: PackageReference[]
  /** Commands that add the packages of other tools, for example "cdec apm install". They run in the session folder before "apm install". */
  apm_commands: string[]
  mcp: PackageReference[]
  permissions: PermissionRule[]
  setup: string[]
  guardrails: GuardrailReference[]
}

/** The base settings of a session type. A session always uses them. Two flavors could contradict each other in these keys. */
export interface SessionSettings extends SessionLayer {
  model: string
  effort?: string
  project_assets: ProjectAssets
  autonomy: Autonomy
  permission_mode: PermissionMode
  opencode: Record<string, unknown>
  claude: ClaudeSettings
  /** The light-plan board: the folder that contains .lpm. A relative path starts from the project folder of the main checkout. */
  board?: string
}

/** The key "claude" of a session type. OpenCode ignores it. The values are names of Claude Code, not aliases of models.yml. */
export interface ClaudeSettings {
  /** The model of the sub-agents whose file names no model. */
  subagent_model?: string
  /** The model for small internal work. Claude Code also uses it for the name "haiku". */
  background_model?: string
  /** For one guardrail, in milliseconds. */
  guardrail_timeout: number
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
  /** Each flavor adds its settings to the base settings when a person selects it. */
  readonly flavors: Record<string, SessionLayer>
  /** The name with the selected flavors. */
  readonly reference: SessionReference
  /** The model of `synopsis_model` in config.yml, with its effort. */
  readonly synopsisModel?: string
  /** The model of `approval_model` in config.yml, with its effort. */
  readonly approvalModel?: string
}

export interface SessionResult {
  /** The exit code of OpenCode. */
  exitCode: number
  /** The guardrails that blocked the last result of the agent. */
  failures: GuardrailFailure[]
  /** The result that the agent declared for its ticket. Without a ticket, no agent declares a result. */
  declaration?: Declaration
  /** The last message of the agent. */
  report: string
  /** In US dollars. It is 0 when OpenCode has no price for the model. */
  cost: number
  /** False when OpenCode has no price for the model. */
  hasPrice: boolean
  /** What a person wrote to the agent during the session. */
  messages: string[]
  /** The ids of the conversations. */
  conversations: string[]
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
  /** The last tool calls, with the newest at the end. */
  recent: RecentCall[]
  /** What a person wrote to the agent during the session. */
  messages: string[]
  /** The start of the "stop" guardrails, while they check the work. */
  checking_since?: string
}

/** One tool call, for a person who looks at the progress. */
export interface RecentCall {
  /** The start, in ISO 8601 format. */
  time: string
  tool: string
  /** The file, the command or the other main input. */
  target: string
  /** The time that the call needed. Nothing while it runs. */
  seconds?: number
}

export interface Usage {
  cost: number
  input: number
  output: number
  reasoning: number
  cacheRead: number
  cacheWrite: number
}
