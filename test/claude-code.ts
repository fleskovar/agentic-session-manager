import { execFile, execFileSync } from 'node:child_process'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'

/** One answer of the model: a text, or the call of a tool. */
export type ClaudeStep = string | { tool: string; input: Record<string, unknown> }

export interface ClaudeRun {
  /** The messages in the last request of the main agent, as JSON. */
  messages: string
  /** The number of requests of the main agent. */
  requests: number
  /** What the person reads, as the JSON lines of Claude Code. */
  output: string
}

interface MessageRequest {
  model: string
  messages: object[]
  tools?: object[]
}

/** The reason to skip a test with the real Claude Code, or false. */
export const NO_CLAUDE = (() => {
  try {
    execFileSync('claude', ['--version'], { stdio: 'pipe' })
    return false
  } catch {
    return 'The program claude is not in the PATH.'
  }
})()

/** Runs the real Claude Code in a folder. A stand-in for the server gives these answers, then "finished". */
export async function runClaude(folder: string, home: string, steps: ClaudeStep[]): Promise<ClaudeRun> {
  const requests: MessageRequest[] = []
  const server = createServer(async (request, response) => {
    let body = ''
    for await (const part of request) body += part
    if (!request.url?.startsWith('/v1/messages') || request.url.includes('count_tokens')) {
      response.writeHead(404).end('{}')
      return
    }
    const message = JSON.parse(body) as MessageRequest
    // Claude Code also asks for a title. That request has no tools.
    const step = message.tools?.length ? steps[requests.push(message) - 1] ?? 'finished' : 'title'
    response.writeHead(200, { 'content-type': 'text/event-stream' }).end(eventsOf(step, message.model))
  })
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
  const inherited = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(CLAUDE|ANTHROPIC)/.test(name)))
  const env = { ...inherited, HOME: home, ANTHROPIC_BASE_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, ANTHROPIC_API_KEY: 'x', CLAUDE_CODE_MAX_RETRIES: '0' }
  const args = ['-p', 'hello', '--allowedTools', 'Bash', '--output-format', 'stream-json', '--verbose', '--include-hook-events']
  try {
    const output = await new Promise<string>((resolve) => {
      execFile('claude', args, { cwd: folder, env, timeout: 50_000 }, (_error, stdout, stderr) => resolve(stdout + stderr)).stdin?.end()
    })
    return { messages: JSON.stringify(requests.at(-1)?.messages ?? []), requests: requests.length, output }
  } finally {
    server.close()
  }
}

/** The answer as the events of the Messages API. */
function eventsOf(step: ClaudeStep, model: string): string {
  const usage = { input_tokens: 1, output_tokens: 1 }
  const isText = typeof step === 'string'
  const events = [
    { type: 'message_start', message: { id: 'message', type: 'message', role: 'assistant', model, content: [], stop_reason: null, usage } },
    { type: 'content_block_start', index: 0, content_block: isText ? { type: 'text', text: '' } : { type: 'tool_use', id: `toolu_${crypto.randomUUID().slice(0, 8)}`, name: step.tool, input: {} } },
    { type: 'content_block_delta', index: 0, delta: isText ? { type: 'text_delta', text: step } : { type: 'input_json_delta', partial_json: JSON.stringify(step.input) } },
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: isText ? 'end_turn' : 'tool_use' }, usage },
    { type: 'message_stop' },
  ]
  return events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join('')
}
