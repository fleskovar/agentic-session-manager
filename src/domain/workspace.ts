import type { EngineSettings, GuardrailDefinition } from './guardrail.ts'
import type { PermissionRule } from './session.ts'

/** The guardrails of a workspace session. Each conversation has its own engine with these settings. */
export interface WorkspaceEngine extends EngineSettings {
  guardrails: GuardrailDefinition[]
}

/** One value that the tool writes in a JSON file of Claude Code, with the value that was there before. */
export interface JsonEdit {
  file: string
  /** The keys, from the root of the file. */
  path: string[]
  value: unknown
  /** True for a new entry of the list at `path`. */
  isListEntry: boolean
  /** The value or the full list before the edit. Undefined when the key was absent. */
  earlier?: unknown
  /** The number of objects on the path that existed before the edit. */
  existingParents: number
}

/** All that one workspace session changed on the computer. The tool writes it before the first change. */
export interface WorkspaceRecord {
  /** The session type with its flavors. */
  sessionType: string
  checkout: string
  /** The main checkout. */
  repository: string
  /** The agent package. Only the tool uses this folder. */
  folder: string
  edits: JsonEdit[]
  /** The path and the hash of each installed file. */
  files: Record<string, string>
  engine: WorkspaceEngine
  /** The rules of the session type. */
  permissions: PermissionRule[]
  /** The rules that protect the workspace session from the agent. They have priority, and their paths are absolute. */
  protection: PermissionRule[]
  /** False during a change, and after a crash. */
  isComplete: boolean
}
