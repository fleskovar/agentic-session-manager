import { appendFileSync, existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Declaration } from '../domain/declaration.ts'
import type { EngineOutcome, VerdictCounts } from '../domain/guardrail.ts'
import type { Activity, SessionType, Usage } from '../domain/session.ts'
import { totalUsage } from './opencode/activity.ts'
import { stateFolder } from './state.ts'

export interface SessionRecord {
  /** The start time in ISO 8601 format. */
  time: string
  project: string
  session_type: string
  model: string
  effort?: string
  ticket?: string
  seconds: number
  exit_code: number
  /** The names of the guardrails that blocked the last result. */
  failures: string[]
  asked_for_help: boolean
  /** In US dollars, from the prices that OpenCode knows. */
  cost: number
  tokens: TokenCounts
  tools: Record<string, number>
  skills: Record<string, number>
  agents: Record<string, number>
  guardrails: Record<string, VerdictCounts>
}

export interface TokenCounts {
  input: number
  output: number
  reasoning: number
  cache_read: number
  cache_write: number
}

interface EndedSession {
  start: Date
  project: string
  sessionType: SessionType
  ticket?: string
  exitCode: number
  failures: string[]
  outcome: EngineOutcome
  declaration?: Declaration
  activity: Activity
}

export function saveRecord({ start, project, sessionType, ticket, exitCode, failures, outcome, declaration, activity }: EndedSession): void {
  const total = (key: keyof Usage) => totalUsage(activity, key)
  const record: SessionRecord = {
    time: start.toISOString(),
    project,
    session_type: sessionType.reference.toString(),
    model: sessionType.model,
    effort: sessionType.effort,
    ticket,
    seconds: Math.round((Date.now() - start.getTime()) / 1000),
    exit_code: exitCode,
    failures,
    asked_for_help: declaration?.kind === 'help',
    cost: total('cost'),
    tokens: { input: total('input'), output: total('output'), reasoning: total('reasoning'), cache_read: total('cacheRead'), cache_write: total('cacheWrite') },
    tools: activity.tools,
    skills: activity.skills,
    agents: activity.agents,
    guardrails: outcome.counts,
  }
  // One short line in one call, so sessions that end at the same time do not mix their lines.
  appendFileSync(recordsFile(), `${JSON.stringify(record)}\n`)
}

export function readRecords(): SessionRecord[] {
  const file = recordsFile()
  if (!existsSync(file)) return []
  return readFileSync(file, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line) as SessionRecord)
}

/** One row for each session type and model. The first row has the names of the columns. */
export function statisticsTable(records: readonly SessionRecord[]): string[][] {
  const groups = Map.groupBy(records, ({ session_type, model, effort }) => [session_type, effort ? `${model}#${effort}` : model].join('\t'))
  const rows = [...groups].sort(([a], [b]) => a.localeCompare(b)).map(([key, sessions]) => {
    const sum = (value: (record: SessionRecord) => number) => sessions.reduce((total, record) => total + value(record), 0)
    return [
      ...key.split('\t'),
      sessions.length,
      sum((record) => Number(record.exit_code !== 0 || record.failures.length > 0 || record.asked_for_help)),
      `${(sum(({ seconds }) => seconds) / 60).toFixed(1)}`,
      sum(({ cost }) => cost).toFixed(2),
      sum(({ tokens }) => tokens.input + tokens.cache_read + tokens.cache_write),
      sum(({ tokens }) => tokens.output + tokens.reasoning),
      sum(({ guardrails }) => Object.values(guardrails).reduce((total, { block }) => total + block, 0)),
    ].map(String)
  })
  return [['TYPE', 'MODEL', 'SESSIONS', 'FAILED', 'MINUTES', 'COST USD', 'TOKENS IN', 'TOKENS OUT', 'BLOCKS'], ...rows]
}

export function recordsFile(): string {
  return join(stateFolder(), 'sessions.jsonl')
}
