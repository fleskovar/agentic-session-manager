/** The content of .agent_sessions/config.yml. */
export interface ProjectConfig {
  tools: Record<string, string>
  worktree: WorktreeSettings
}

export interface WorktreeSettings {
  folder?: string
  link: string[]
  copy: string[]
  run: string[]
  install: string[]
}
