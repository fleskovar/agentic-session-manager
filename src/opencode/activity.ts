import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export interface Usage {
  cost: number
  input: number
  output: number
  reasoning: number
  cacheRead: number
  cacheWrite: number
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

const NO_ACTIVITY: Activity = { usage: {}, tools: {}, skills: {}, agents: {}, report: '' }

export class ActivityLog {
  readonly #file: string
  readonly #activity: Activity

  constructor(sessionFolder: string) {
    this.#file = join(sessionFolder, 'activity.json')
    this.#activity = readActivity(sessionFolder)
  }

  addToolCall(tool: string, input: unknown): void {
    const { tools, skills, agents } = this.#activity
    increase(tools, tool)
    const values = (typeof input === 'object' && input !== null ? input : {}) as Record<string, unknown>
    if (tool === 'skill') increase(skills, String(values.id ?? values.name ?? values.skill))
    if (tool === 'subagent') increase(agents, String(values.agent))
    this.#save()
  }

  setUsage(session: string, usage: Usage): void {
    this.#activity.usage[session] = usage
    this.#save()
  }

  setReport(report: string): void {
    this.#activity.report = report
    this.#save()
  }

  #save(): void {
    writeFileSync(this.#file, JSON.stringify(this.#activity))
  }
}

export function readActivity(sessionFolder: string): Activity {
  const file = join(sessionFolder, 'activity.json')
  return existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as Activity) : structuredClone(NO_ACTIVITY)
}

/** The sum of the main agent and its sub-agents. */
export function totalUsage({ usage }: Activity, key: keyof Usage): number {
  return Object.values(usage).reduce((sum, session) => sum + session[key], 0)
}

function increase(counts: Record<string, number>, name: string): void {
  counts[name] = (counts[name] ?? 0) + 1
}
