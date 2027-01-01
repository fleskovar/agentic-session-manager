import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Activity, RecentCall, Usage } from '../../domain/session.ts'
import { JsonFile } from '../json-file.ts'

export const NO_ACTIVITY: Activity = { usage: {}, tools: {}, skills: {}, agents: {}, report: '', recent: [], messages: [] }
const MAX_RECENT = 10
/** In characters. */
const MAX_TARGET_LENGTH = 300
/** The inputs that say what a call is about. The first one that a call has is the target. */
const TARGET_KEYS = ['path', 'command', 'pattern', 'query', 'url', 'id', 'name', 'prompt', 'description']

export class ActivityLog {
  readonly #file: string
  readonly #activity: Activity
  /** The calls that run now, by their key. */
  readonly #running = new Map<string, RecentCall>()

  constructor(sessionFolder: string) {
    this.#file = join(sessionFolder, 'activity.json')
    this.#activity = readActivity(sessionFolder)
  }

  /** `key` is different for each call. */
  startToolCall(key: string, tool: string, input: unknown): RecentCall {
    const call = { time: new Date().toISOString(), tool, target: targetOf(input) }
    this.#running.set(key, call)
    this.#activity.recent = [...this.#activity.recent, call].slice(-MAX_RECENT)
    this.#save()
    return call
  }

  endToolCall(key: string, tool: string, input: unknown): void {
    const call = this.#running.get(key)
    if (call) call.seconds = (Date.now() - Date.parse(call.time)) / 1000
    this.#running.delete(key)
    const { tools, skills, agents } = this.#activity
    increase(tools, tool)
    const values = valuesOf(input)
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

  /** A text that a person wrote to the agent. */
  addMessage(text: string): void {
    this.#activity.messages.push(text)
    this.#save()
  }

  /** Records that the "stop" guardrails check the work, until the action ends. */
  async whileChecking<Result>(action: () => Promise<Result>): Promise<Result> {
    this.#activity.checking_since = new Date().toISOString()
    this.#save()
    try {
      return await action()
    } finally {
      this.#activity.checking_since = undefined
      this.#save()
    }
  }

  /** In one step, because the worker reads the file during the session. */
  #save(): void {
    JsonFile.save(this.#file, this.#activity)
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

/** False when the models gave answers and OpenCode has no price for them. */
export function hasPrice(activity: Activity): boolean {
  return totalUsage(activity, 'cost') > 0 || totalUsage(activity, 'output') === 0
}

function targetOf(input: unknown): string {
  const values = valuesOf(input)
  const key = TARGET_KEYS.find((name) => typeof values[name] === 'string')
  return key === undefined ? '' : String(values[key]).replace(/\s+/g, ' ').trim().slice(0, MAX_TARGET_LENGTH)
}

function valuesOf(input: unknown): Record<string, unknown> {
  return (typeof input === 'object' && input !== null ? input : {}) as Record<string, unknown>
}

function increase(counts: Record<string, number>, name: string): void {
  counts[name] = (counts[name] ?? 0) + 1
}
