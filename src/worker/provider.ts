import { spawn } from 'node:child_process'
import { join } from 'node:path'
import { z } from 'zod'
import type { Escalation, WorkerConfig } from './config.ts'

const CLI = join(import.meta.dirname, '../cli.ts')
const TIMEOUT_MS = 120_000

const ticket = z.object({
  id: z.string().min(1),
  title: z.string(),
  prompt: z.string().min(1),
  metadata: z.record(z.string(), z.unknown()).default({}),
  turns: z.number().int().nonnegative().optional(),
})
const nextOutput = z.object({ ticket: ticket.nullable() })

export interface Ticket {
  id: string
  title: string
  prompt: string
  metadata: Record<string, unknown>
  /** How often an agent took this ticket since a person last cleared its flag. Only `max_turns` needs it. */
  turns?: number
}

export interface Completion {
  ticket: string
  report: string
  commit?: string
}

export interface Failure {
  ticket: string
  /** Why the ticket is not complete, for the person or the agent that reads the board. */
  message: string
  /** The last message of the agent. */
  report: string
  /** The local branch that has the unfinished changes. */
  branch?: string
  /** "retry": the ticket has no defect, for example when a person stopped the worker. It goes back to the queue. */
  action: FailureAction
  /** The new owner. An escalation without it waits for any person. */
  escalate?: Escalation
}

export type FailureAction = 'escalate' | 'retry'

/** The input of a provider command. */
export interface ProviderInput {
  identity: string
  options: Record<string, unknown>
}

/** Calls the provider command: one JSON object on stdin, one JSON object on stdout. */
export class Provider {
  readonly #folder: string
  readonly #worker: WorkerConfig

  constructor(folder: string, worker: WorkerConfig) {
    this.#folder = folder
    this.#worker = worker
  }

  async next(): Promise<Ticket | null> {
    return nextOutput.parse(await this.#call('next', {})).ticket
  }

  async complete(completion: Completion): Promise<void> {
    await this.#call('complete', completion)
  }

  async fail(failure: Failure): Promise<void> {
    await this.#call('fail', failure)
  }

  async #call(operation: string, data: object): Promise<unknown> {
    const { identity, provider: { command, options } } = this.#worker
    const input: ProviderInput = { identity, options, ...data }
    const output = await runProvider([...command, operation], this.#folder, JSON.stringify(input))
    try {
      return JSON.parse(output)
    } catch (error) {
      throw new Error(`The provider returned no JSON object for "${operation}": ${output.slice(0, 500) || 'no output'}`, { cause: error })
    }
  }
}

function runProvider(command: string[], cwd: string, input: string): Promise<string> {
  // "agent" is this program, also when it is not in PATH.
  const [program = '', ...args] = command[0] === 'agent' ? [process.execPath, CLI, ...command.slice(1)] : command
  return new Promise((resolve, reject) => {
    // In its own process group, so that Ctrl+C does not stop a change of the board.
    const child = spawn(program, args, { cwd, detached: true, stdio: ['pipe', 'pipe', 'inherit'], timeout: TIMEOUT_MS })
    let output = ''
    child.stdout.on('data', (data: Buffer) => { output += data.toString() })
    child.stdin.on('error', () => {})
    child.stdin.end(input)
    child.once('error', reject)
    child.once('close', (code, signal) => {
      if (code === 0) resolve(output)
      else reject(new Error(`The provider command "${command.join(' ')}" failed with ${signal ?? `exit code ${code}`}.`))
    })
  })
}
