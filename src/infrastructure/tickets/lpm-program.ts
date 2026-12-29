import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { UserError } from '../../domain/user-error.ts'

/** A list of all issues can be larger than the default limit of 1 MiB. */
const MAX_OUTPUT = 64 * 1024 * 1024
const MCP_START = [
  { jsonrpc: '2.0', id: 0, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'asm', version: '1' } } },
  { jsonrpc: '2.0', method: 'notifications/initialized' },
]

const mcpReply = z.object({
  id: z.number(),
  result: z.object({ isError: z.boolean().default(false), content: z.array(z.object({ text: z.string() })).default([]) }).optional(),
  error: z.object({ message: z.string() }).optional(),
})

interface ToolCall {
  tool: string
  input: object
}

interface ToolReply {
  isError: boolean
  text: string
}

/**
 * The program `lpm` in the PATH, for one board. It is optional: only a person who uses a light-plan board has it.
 * "lpm mcp" gives JSON, and the other commands also run the conditions of an issue to their end.
 */
export class Lpm {
  readonly #environment: NodeJS.ProcessEnv

  /** Without a folder, `lpm` uses the board of LPM_BOARD_PATH. `identity` is the person who makes the changes. */
  constructor(boardFolder?: string, identity?: string) {
    // Nobody reads the prompt of an action here. The guardrail "ticket-actions" fires the actions and gives them to the agent.
    this.#environment = { ...process.env, LPM_AUTO_ACTIONS: '0', NO_COLOR: '1', ...(identity && { LPM_USER: identity }) }
    if (boardFolder === undefined) return
    const board = join(boardFolder, '.lpm')
    this.#environment.LPM_BOARD_PATH = existsSync(board) ? board : boardFolder
  }

  /** Calls one tool of "lpm mcp" and returns its JSON. */
  call(tool: string, input: object = {}): unknown {
    const [reply] = this.#callAll([{ tool, input }])
    return this.#jsonOf(reply)
  }

  /** Returns the documents with these ids. An id that the board does not have gives no document. */
  documents(ids: readonly string[]): unknown[] {
    const [board, ...replies] = this.#callAll([{ tool: 'board_overview', input: {} }, ...ids.map((id) => ({ tool: 'get_document', input: { id, includeComments: false } }))])
    // Without an error here, the board is valid. A failed "get_document" then means only that the id is unknown.
    this.#jsonOf(board)
    return replies.filter(({ isError }) => !isError).map((reply) => this.#jsonOf(reply))
  }

  /** Runs one command that changes the board, and returns its output. */
  run(args: readonly string[], input = ''): string {
    const { error, status, signal, stdout, stderr } = spawnSync('lpm', args, { env: this.#environment, input, encoding: 'utf8', maxBuffer: MAX_OUTPUT })
    if (error && 'code' in error && error.code === 'ENOENT') throw new UserError('This needs the program "lpm". Run "npm install --global light-plan", or use a different provider.', { cause: error })
    if (error) throw error
    if (status !== 0) throw new UserError(`"lpm ${args.slice(0, 3).join(' ')}" failed with ${signal ?? `exit code ${status}`}.\n${stdout}${stderr}`.trimEnd())
    return stdout
  }

  /** All calls use one process, because its start takes most of the time. */
  #callAll(calls: readonly ToolCall[]): ToolReply[] {
    const requests = calls.map(({ tool, input }, index) => ({ jsonrpc: '2.0', id: index + 1, method: 'tools/call', params: { name: tool, arguments: input } }))
    const output = this.run(['mcp'], [...MCP_START, ...requests].map((message) => `${JSON.stringify(message)}\n`).join(''))
    return output.trim().split('\n')
      .map((line) => mcpReply.parse(JSON.parse(line)))
      .filter(({ id }) => id > 0)
      .sort((left, right) => left.id - right.id)
      .map(({ result, error }) => ({ isError: result?.isError ?? true, text: result?.content[0]?.text ?? error?.message ?? '' }))
  }

  #jsonOf(reply: ToolReply | undefined): unknown {
    if (!reply || reply.isError) throw new UserError(reply?.text || 'lpm gave no answer.')
    return JSON.parse(reply.text)
  }
}
