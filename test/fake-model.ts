import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'

type ChatRequest = { model: string; messages: { role: string; content: unknown }[]; tools?: { function: { name: string } }[] }

export type FakeModel = {
  url: string
  requests: ChatRequest[]
  /** All text that the agent sent in the first request with this prompt. */
  sentText: (prompt: string) => string
  /** The first request of the sub-agent that got this task. */
  delegatedRequest: (task: string) => ChatRequest
  /** The result of the shell command that the prompt "RUN <command>" requested. */
  toolResult: (command: string) => string
  close: () => void
}

/**
 * An OpenAI-compatible server that records what the agent sent. It answers "done", but a prompt "RUN <command>" gets
 * one call of the shell tool first. A prompt "HELP <reason>" gets one call of the tool ask_for_help. A prompt
 * "DELEGATE <agent> <task>" gives the task to a sub-agent. A prompt "WRITE <path>" gets one call of the tool write.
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
    const [, action, value] = (last?.role === 'user' && /(RUN|WRITE|HELP|DELEGATE) ([^"\\]+)/.exec(JSON.stringify(last.content))) || []
    const call = toolCall(action, value)
    const delta = chat.tools?.length && value ? { tool_calls: [{ index: 0, id: 'call', type: 'function', function: call }] } : { content: 'done' }
    response.write(chunk({ delta: { role: 'assistant', ...delta }, finish_reason: null }))
    response.write(chunk({ delta: {}, finish_reason: 'tool_calls' in delta ? 'tool_calls' : 'stop' }, { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 }))
    response.end('data: [DONE]\n\n')
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  const sentText = (prompt: string) => {
    const request = requests.find(({ messages }) => messages.some(({ role, content }) => role === 'user' && JSON.stringify(content).includes(prompt)))
    if (!request) throw new Error(`The model got no request for "${prompt}".`)
    return JSON.stringify(request)
  }
  const delegatedRequest = (task: string) => {
    const request = requests.find(({ messages }) => messages.some(({ role, content }) => role === 'user' && /spawned by another session/.test(JSON.stringify(content)) && JSON.stringify(content).includes(task)))
    if (!request) throw new Error(`No sub-agent got the task "${task}".`)
    return request
  }
  const toolResult = (command: string) => {
    const request = requests.find(({ messages }) => messages.at(-1)?.role === 'tool' && JSON.stringify(messages).includes(`RUN ${command}`))
    if (!request) throw new Error(`The model got no tool result for "${command}".`)
    return JSON.stringify(request.messages.at(-1)?.content)
  }
  return { url: `http://127.0.0.1:${port}/v1`, requests, sentText, delegatedRequest, toolResult, close: () => server.close() }
}

function toolCall(action = '', value = ''): { name: string; arguments: string } {
  const [agent, ...task] = value.split(' ')
  switch (action) {
    case 'RUN': return { name: 'shell', arguments: JSON.stringify({ command: value, description: 'Test' }) }
    case 'WRITE': return { name: 'write', arguments: JSON.stringify({ path: value, content: 'text' }) }
    case 'DELEGATE': return { name: 'subagent', arguments: JSON.stringify({ agent, prompt: task.join(' '), description: 'Test' }) }
    default: return { name: 'ask_for_help', arguments: JSON.stringify({ reason: value }) }
  }
}
