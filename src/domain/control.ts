export const AUTONOMIES = ['ask', 'auto'] as const

/** What an agent does when a requirement is not clear: it asks, or it decides and reports the decision. */
export type Autonomy = (typeof AUTONOMIES)[number]

export const PERMISSION_MODES = ['manual', 'accept_edits', 'plan', 'allow_all'] as const

/** Which tool calls need an approval. `ModeRules` has the table. */
export type PermissionMode = (typeof PERMISSION_MODES)[number]

/** Who can answer the agent: a person at the terminal, nobody (`--prompt`), or the board of a worker. */
export type Audience = 'person' | 'nobody' | 'ticket'

/** How much an agent does alone. A worker file, a squad, an agent of a squad and the command line have these keys. */
export interface ControlSettings {
  autonomy?: Autonomy
  permission_mode?: PermissionMode
}
