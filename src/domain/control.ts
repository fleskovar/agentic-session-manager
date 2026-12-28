export const AUTONOMIES = ['ask', 'auto'] as const

/** What an agent does when a requirement is not clear: it asks, or it decides and reports the decision. */
export type Autonomy = (typeof AUTONOMIES)[number]

/** Who can answer the agent: a person at the terminal, nobody (`--prompt`), or the board of a worker. */
export type Audience = 'person' | 'nobody' | 'ticket'

/** How much an agent does alone. A worker file, a squad, an agent of a squad and the command line have these keys. */
export interface ControlSettings {
  autonomy?: Autonomy
}
