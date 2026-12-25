import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'

type ChatRequest = { model: string; messages: { role: string; content: unknown }[]; tools?: { function: { name: string } }[] }

export type FakeModel = { url: string; requests: ChatRequest[]; close: () => void }

/**
 * An OpenAI-compatible server that records what the agent sent. It answers "done", but a prompt "RUN <command>" gets
 * one call of the shell tool first.
 */
export async function startFakeModel(): Promise<FakeModel> {
  const requests: ChatRequest[] = []
  const server = createServer(async (request, response) => {
    let body = ''
    for await (const part of request) body += part
    const chat = JSON.parse(body) as ChatRequest
    // OpenCode also asks for a session title. That request has no tools.
    if (chat.tools?.length) requests.push(chat)
    const chunk = (choice: object, usage?: object) =>
      `data: ${JSON.stringify({ id: '1', object: 'chat.completion.chunk', created: 1, model: 'fake', choices: [{ index: 0, ...choice }], usage })}\n\n`
    response.writeHead(200, { 'content-type': 'text/event-stream' })
    const last = chat.messages.at(-1)
    const [, command] = (last?.role === 'user' && /RUN ([^"\\]+)/.exec(JSON.stringify(last.content))) || []
    const shellCall = { index: 0, id: 'call', type: 'function', function: { name: 'shell', arguments: JSON.stringify({ command, description: 'Test' }) } }
    const delta = chat.tools?.length && command ? { tool_calls: [shellCall] } : { content: 'done' }
    response.write(chunk({ delta: { role: 'assistant', ...delta }, finish_reason: null }))
    response.write(chunk({ delta: {}, finish_reason: 'tool_calls' in delta ? 'tool_calls' : 'stop' }, { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 }))
    response.end('data: [DONE]\n\n')
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  return { url: `http://127.0.0.1:${port}/v1`, requests, close: () => server.close() }
}
