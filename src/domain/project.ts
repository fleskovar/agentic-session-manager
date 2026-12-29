/** The content of .asm/config.yml. */
export interface ProjectConfig {
  tools: Record<string, string>
  worktree: WorktreeSettings
  /** The model that writes the synopsis of a conversation. Without it, the model of the session writes it. */
  synopsis_model?: string
  /** The model that judges the tool calls in the permission mode "auto". */
  approval_model?: string
}

export interface WorktreeSettings {
  folder?: string
  link: string[]
  copy: string[]
  run: string[]
  install: string[]
}
