import { spawn } from 'node:child_process'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import type { TicketAttempt } from '../src/domain/attempt.ts'
import type { WorkerRun } from '../src/domain/worker-run.ts'
import { RunFolder } from '../src/infrastructure/run-folder.ts'
import { TicketHistory } from '../src/infrastructure/ticket-history.ts'

const CLI = join(import.meta.dirname, '../src/entry/cli.ts')
const LIMIT_MS = 30_000

type TestProject = { project: string; env: Record<string, string> }

/** Uses the state folder of a test project for one action that does not wait. */
export function inState<Result>({ env }: TestProject, action: () => Result): Result {
  const { HOME, XDG_STATE_HOME } = process.env
  Object.assign(process.env, { HOME: env.HOME, XDG_STATE_HOME: '' })
  try {
    return action()
  } finally {
    process.env.HOME = HOME
    if (XDG_STATE_HOME === undefined) delete process.env.XDG_STATE_HOME
    else process.env.XDG_STATE_HOME = XDG_STATE_HOME
  }
}

/** Waits for a value that is not false or undefined. */
export async function until<Value>(what: string, read: () => Value | undefined | false): Promise<Value> {
  for (const end = Date.now() + LIMIT_MS; Date.now() < end; await sleep(50)) {
    const value = read()
    if (value !== undefined && value !== false) return value
  }
  throw new Error(`This did not occur in ${LIMIT_MS / 1000} seconds: ${what}`)
}

export const attemptsOf = (worker: TestProject): TicketAttempt[] => inState(worker, () => new TicketHistory(worker.project).attempts())

/** Starts the worker "night" and does not wait for its end. */
export function startInBackground(worker: TestProject, ...options: string[]) {
  const earlier = new Set(inState(worker, () => RunFolder.all(worker.project)).map(({ id }) => id))
  const child = spawn(process.execPath, [CLI, 'run', 'night', ...options], { cwd: worker.project, env: { ...process.env, ...worker.env }, stdio: ['ignore', 'pipe', 'pipe'] })
  let stderr = ''
  child.stderr.on('data', (data: Buffer) => { stderr += data.toString() })
  child.stdout.resume()
  const ended = new Promise<number | string>((resolve) => child.once('close', (code, signal) => resolve(code ?? signal ?? -1)))
  const findFolder = () => inState(worker, () => RunFolder.all(worker.project)).find(({ id }) => !earlier.has(id))
  /** Waits until the run has this state, and returns its folder and its state. */
  const runWith = (what: string, matches: (run: WorkerRun) => boolean) => until(`${what}\n${stderr}`, () => {
    const folder = findFolder()
    const run = folder?.read()
    return folder && run && matches(run) ? { folder, run } : undefined
  })
  return { child, ended, runWith, stderr: () => stderr }
}
