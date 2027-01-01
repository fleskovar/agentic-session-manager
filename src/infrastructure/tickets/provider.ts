import { spawn } from 'node:child_process'
import { join } from 'node:path'
import { z } from 'zod'
import type { Completion, Failure, QueuedTicket, Ticket, TicketProvider, TicketRelease } from '../../domain/ticket.ts'
import type { QueueAccess } from '../../domain/worker-run.ts'

const CLI = join(import.meta.dirname, '../../entry/cli.ts')
/** lpm measures the numbers in the conditions of a ticket when the ticket starts, for example the number of tests. */
const TIMEOUT_MS = 10 * 60_000

const ticket = z.object({
  id: z.string().min(1),
  title: z.string(),
  prompt: z.string().min(1),
  metadata: z.record(z.string(), z.unknown()).default({}),
  turns: z.number().int().nonnegative().optional(),
  branch: z.object({ name: z.string().min(1), base: z.string().min(1) }).optional(),
})
const nextOutput = z.object({ ticket: ticket.nullable() })
const listOutput = z.object({
  tickets: z.array(z.object({
    id: z.string().min(1),
    title: z.string(),
    assignee: z.string().optional(),
    state: z.enum(['ready', 'blocked', 'unreleased', 'waits_for_person']),
    blocked_by: z.array(z.string()).default([]),
  })),
})

/** The input of a provider command. */
export interface ProviderInput {
  identity: string
  options: Record<string, unknown>
}

/** Calls the provider command: one JSON object on stdin, one JSON object on stdout. */
export class Provider implements TicketProvider {
  readonly #access: QueueAccess
  readonly #log: (text: string) => void

  /** `log` gets what a command writes to stderr. */
  constructor(access: QueueAccess, log: (text: string) => void = console.error) {
    this.#access = access
    this.#log = log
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

  async list(): Promise<QueuedTicket[]> {
    return listOutput.parse(await this.#call('list', {})).tickets
  }

  async release(release: TicketRelease): Promise<void> {
    await this.#call('release', release)
  }

  async #call(operation: string, data: object): Promise<unknown> {
    const { identity, provider: { command, options } } = this.#access
    const input: ProviderInput = { identity, options, ...data }
    const output = await this.#run([...command, operation], JSON.stringify(input))
    try {
      return JSON.parse(output)
    } catch (error) {
      throw new Error(`The provider returned no JSON object for "${operation}": ${output.slice(0, 500) || 'no output'}`, { cause: error })
    }
  }

  #run(command: string[], input: string): Promise<string> {
    const { folder, board } = this.#access
    // "asm" is this program, also when it is not in PATH.
    const [program = '', ...args] = command[0] === 'asm' ? [process.execPath, CLI, ...command.slice(1)] : command
    return new Promise((resolve, reject) => {
      const env = { ...process.env, ...(board !== undefined && { LPM_BOARD_PATH: board }) }
      // In its own process group, so that Ctrl+C does not stop a change of the board.
      const child = spawn(program, args, { cwd: folder, env, detached: true, stdio: 'pipe', timeout: TIMEOUT_MS })
      let output = ''
      let problem = ''
      child.stdout.on('data', (data: Buffer) => { output += data.toString() })
      child.stderr.on('data', (data: Buffer) => { problem += data.toString() })
      child.stdin.on('error', () => {})
      child.stdin.end(input)
      child.once('error', reject)
      child.once('close', (code, signal) => {
        if (code === 0) {
          if (problem) this.#log(problem.trimEnd())
          resolve(output)
        } else reject(new Error(`The provider command "${command.join(' ')}" failed with ${signal ?? `exit code ${code}`}.${problem && `\n${problem.trimEnd()}`}`))
      })
    })
  }
}
