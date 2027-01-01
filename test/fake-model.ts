import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { setTimeout as sleep } from 'node:timers/promises'

type ChatMessage = { role: string; content: unknown; tool_calls?: { function: { name: string } }[] }
type ChatRequest = { model: string; messages: ChatMessage[]; tools?: { function: { name: string } }[] }

export type FakeModel = {
  url: string
  requests: ChatRequest[]
  /** The requests for the synopsis of a conversation. */
  synopsisRequests: ChatRequest[]
  /** The requests that ask for a decision about a tool call. */
  judgeRequests: ChatRequest[]
  /** All text that the agent sent in the first request with this prompt. */
  sentText: (prompt: string) => string
  /** The first request of the sub-agent that got this task. */
  delegatedRequest: (task: string) => ChatRequest
  /** The result of the shell command that the prompt "RUN <command>" requested. */
  toolResult: (command: string) => string
  /** The result of the tool call that this prompt requested. */
  resultOf: (prompt: string) => string
  close: () => void
}

/**
 * An OpenAI-compatible server that records what the agent sent. It answers "done", but a prompt "RUN <command>" gets
 * one call of the shell tool first. A prompt "HELP <reason>" gets one call of the tool ask_for_help. A prompt
 * "DELEGATE <agent> <task>" gives the task to a sub-agent. A prompt "WRITE <path>" or "READ <path>" gets one call of
 * the tool write or read. In the session of a ticket, it calls complete_ticket before it answers "done". A prompt
 * "QUESTION <text>" gets the text as the answer each time. A prompt "QUESTION-ONCE <text>" gets it one time, and
 * then one call of complete_ticket with an assumption. A prompt "INCOMPLETE <text>" gets a call of complete_ticket without
 * the assumptions. A prompt "EXECUTE <code>" gets one call of the tool execute, which can call MCP servers. The synopsis of a conversation is "Synopsis by <model>". The server refuses the synopsis of a
 * conversation that contains REFUSE-SYNOPSIS. In a path, SESSION is the folder of the session. The title of a conversation that contains SLOW-TITLE takes 2 seconds.
 * The synopsis of a conversation that contains SLOW-SYNOPSIS takes 5 seconds.
 * A request to park the ticket gets one call of park_ticket with the note "HANDOVER-NOTE".
 * It judges a tool call by a word in the call: JUDGE-NO refuses it, JUDGE-UNCLEAR gets no clear answer, JUDGE-FAIL gets an
 * error. It allows each other call.
 */
export async function startFakeModel(): Promise<FakeModel> {
  const requests: ChatRequest[] = []
  const synopsisRequests: ChatRequest[] = []
  const judgeRequests: ChatRequest[] = []
  const server = createServer(async (request, response) => {
    let body = ''
    for await (const part of request) body += part
    const chat = JSON.parse(body) as ChatRequest
    // OpenCode also asks for a session title. That request has no tools.
    if (chat.tools?.length) requests.push(chat)
    const isSynopsis = !chat.tools?.length && body.includes('Write a synopsis')
    if (isSynopsis) synopsisRequests.push(chat)
    const isJudge = !chat.tools?.length && body.includes('You approve or refuse one tool call')
    if (isJudge) judgeRequests.push(chat)
    // The task contains the word too, so only the call counts.
    const judgedCall = isJudge ? body.slice(body.lastIndexOf('# Call')) : ''
    if ((isSynopsis && body.includes('REFUSE-SYNOPSIS')) || judgedCall.includes('JUDGE-FAIL')) {
      response.writeHead(400, { 'content-type': 'application/json' }).end('{"error":{"message":"refused"}}')
      return
    }
    const chunk = (choice: object, usage?: object) =>
      `data: ${JSON.stringify({ id: '1', object: 'chat.completion.chunk', created: 1, model: 'fake', choices: [{ index: 0, ...choice }], usage })}\n\n`
    if (!isSynopsis && !chat.tools?.length && body.includes('SLOW-TITLE')) await sleep(2000)
    if (isSynopsis && body.includes('SLOW-SYNOPSIS')) await sleep(5000)
    response.writeHead(200, { 'content-type': 'text/event-stream' })
    const last = chat.messages.at(-1)
    const [, action, value] = (last?.role === 'user' && /(RUN|EXECUTE|WRITE|READ|HELP|DELEGATE|INCOMPLETE) ([^"\\]+)/.exec(JSON.stringify(last.content))) || []
    const sessionFolder = /\/[^\s"\\]*asm-session-[\w-]+/.exec(body)?.[0] ?? ''
    const answer = isJudge ? judgement(judgedCall) : nextAnswer(chat, action, value?.replace('SESSION', sessionFolder))
    const delta = typeof answer === 'string' ? { content: isSynopsis ? `Synopsis by\n${chat.model}` : answer } : { tool_calls: [{ index: 0, id: 'call', type: 'function', function: answer }] }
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
  const resultOf = (prompt: string) => {
    const request = requests.find(({ messages }) => messages.at(-1)?.role === 'tool' && JSON.stringify(messages).includes(prompt))
    if (!request) throw new Error(`The model got no tool result for "${prompt}".`)
    return JSON.stringify(request.messages.at(-1)?.content)
  }
  const toolResult = (command: string) => resultOf(`RUN ${command}`)
  return { url: `http://127.0.0.1:${port}/v1`, requests, synopsisRequests, judgeRequests, sentText, delegatedRequest, toolResult, resultOf, close: () => server.close() }
}

function judgement(call: string): string {
  if (call.includes('JUDGE-UNCLEAR')) return 'It is possibly fine.'
  return call.includes('JUDGE-NO') ? 'REFUSE: JUDGE-REASON' : 'ALLOW'
}

type ToolCall = { name: string; arguments: string }

const DECLARATIONS = ['complete_ticket', 'ask_for_help', 'park_ticket']

/** A text, or one call of a tool. */
function nextAnswer({ messages, tools = [] }: ChatRequest, action?: string, value?: string): string | ToolCall {
  if (tools.length === 0) return 'done'
  const texts = messages.filter(({ role }) => role === 'user').map(({ content }) => JSON.stringify(content))
  const [, once, question] = /QUESTION(-ONCE)? ([^"\\]+)/.exec(texts.join('\n')) ?? []
  const hasAnswered = messages.some(({ role, content }) => role === 'assistant' && question !== undefined && JSON.stringify(content)?.includes(question))
  if (question && !(once && hasAnswered)) return question
  if (value) return toolCall(action, value)
  if (messages.at(-1)?.role === 'user' && texts.at(-1)?.includes('asks you to park this ticket')) return { name: 'park_ticket', arguments: JSON.stringify({ note: 'HANDOVER-NOTE' }) }
  const lastCall = messages.at(-1)?.role === 'tool' ? messages.findLast(({ tool_calls }) => tool_calls)?.tool_calls?.at(-1)?.function.name : undefined
  if (!tools.some(({ function: { name } }) => name === 'complete_ticket') || DECLARATIONS.includes(lastCall ?? '')) return 'done'
  return { name: 'complete_ticket', arguments: JSON.stringify({ report: 'done', assumptions: question ? [`Answer to: ${question}`] : [] }) }
}

function toolCall(action = '', value = ''): ToolCall {
  const [agent, ...task] = value.split(' ')
  switch (action) {
    case 'RUN': return { name: 'shell', arguments: JSON.stringify({ command: value, description: 'Test' }) }
    case 'EXECUTE': return { name: 'execute', arguments: JSON.stringify({ code: value }) }
    case 'WRITE': return { name: 'write', arguments: JSON.stringify({ path: value, content: 'text' }) }
    case 'READ': return { name: 'read', arguments: JSON.stringify({ path: value }) }
    case 'INCOMPLETE': return { name: 'complete_ticket', arguments: JSON.stringify({ report: value }) }
    case 'DELEGATE': return { name: 'subagent', arguments: JSON.stringify({ agent, prompt: task.join(' '), description: 'Test' }) }
    default: return { name: 'ask_for_help', arguments: JSON.stringify({ reason: value }) }
  }
}
