import { dirname } from 'node:path'
import type { Plugin } from '@opencode/plugin'
import { GuardrailEngine } from '../application/guardrail-engine.ts'
import { PermissionGate } from '../application/permission-gate.ts'
import type { PluginSettings } from '../application/session.ts'
import { CONTINUE_REQUEST, PARK_REQUEST, TicketDeclaration } from '../application/ticket-declaration.ts'
import { PERMISSION_MODES } from '../domain/control.ts'
import type { CompletedTicket } from '../domain/declaration.ts'
import { ALLOW, isBlocked, type GuardrailResult } from '../domain/guardrail.ts'
import { ActivityLog } from '../infrastructure/opencode/activity.ts'
import { ApprovalJudge } from '../infrastructure/opencode/approval-judge.ts'
import { ConversationLog } from '../infrastructure/opencode/conversation-log.ts'
import { SynopsisWriter } from '../infrastructure/opencode/synopsis-writer.ts'
import { TextModel } from '../infrastructure/opencode/text-model.ts'

type PluginDefinition = Parameters<typeof Plugin.define>[0]

/** In characters, for a title that is the first line of a request. */
const MAX_TITLE_LENGTH = 100
/** Of the task for the approval model. The first request gives the subject, and the last requests can change it. */
const LAST_REQUESTS = 3
/** In characters, for each request. */
const MAX_REQUEST_LENGTH = 4000

/** Connects the guardrails and the permission mode to the hooks of OpenCode. The session folder contains a file that calls this function. */
export function createPlugin({ engineFolder, project, synopsisModel, approvalModel, hasTicket, gate: gateSettings }: PluginSettings): PluginDefinition {
  return {
    id: 'agentic-session-manager',
    async setup({ session, tool, event, experimental, permission, agent, command }) {
      const judge = approvalModel ? new ApprovalJudge(new TextModel(approvalModel, experimental.generate.text), project) : undefined
      const gate = new PermissionGate(gateSettings, judge)
      /** The requests of each conversation. OpenCode can remove them from the context, but the approval model needs them. */
      const requests = new Map<string, string[]>()
      /** The tool calls that run now. The permission hook does not get the input of a tool. */
      const toolCalls = new Map<string, ToolCall>()
      await session.hook('prompt', async ({ sessionID, prompt }) => {
        const earlier = requests.get(sessionID)
        requests.set(sessionID, [...(earlier ?? []), prompt.text.slice(0, MAX_REQUEST_LENGTH)])
        const isFromPerson = earlier !== undefined && ![PARK_REQUEST, CONTINUE_REQUEST].includes(prompt.text)
        if (isFromPerson && await mainConversation(sessionID) === sessionID) activity.addMessage(prompt.text)
      })
      let agentsReady: Promise<void> | undefined
      await tool.hook('execute.before', async ({ messageID, id, tool, input }) => {
        toolCalls.set(`${messageID} ${id}`, { tool, input })
        await (agentsReady ??= askGate())
      })
      await tool.hook('execute.after', ({ messageID, id }) => {
        toolCalls.delete(`${messageID} ${id}`)
      })
      await permission.hook('evaluate', async (call) => {
        const { action, resources, effect, source, metadata } = call
        const toolCall = source && toolCalls.get(`${source.messageID} ${source.id}`)
        // An MCP tool can run inside the tool "execute". Then only the metadata has its input.
        const judged = { action, resources, effect, metadata: metadata?.input === undefined ? { ...toolCall } : { input: metadata.input } }
        const answer = await gate.evaluate(judged, () => readTask(call.sessionID))
        // The permission question of OpenCode does not show the message, so the person reads the reason in the chat.
        if (answer.effect === 'ask' && answer.message) await show(await mainConversation(call.sessionID), answer.message)
        Object.assign(call, answer)
      })
      if (gateSettings.isAttended) {
        await command.transform((commands) => {
          commands.add({
            name: 'mode',
            description: `Change the permission mode: ${PERMISSION_MODES.join(', ')}`,
            execute: async ({ sessionID, prompt }) => {
              await show(sessionID, gate.setMode(prompt.text))
            },
          })
        })
      }

      const engine = await GuardrailEngine.load(engineFolder)
      const activity = new ActivityLog(dirname(engineFolder))
      const log = new ConversationLog(dirname(engineFolder), project)
      const declaration = hasTicket ? new TicketDeclaration(dirname(engineFolder)) : undefined
      const writer = new SynopsisWriter(new TextModel(synopsisModel, experimental.generate.text))
      void recordUsage()
      void recordTitles()
      void recordTexts()

      if (declaration) {
        await tool.transform((tools) => {
          tools.add({
            name: 'complete_ticket',
            description: 'Declare that the work on this ticket is complete. The ticket closes only after this call. Call it after you verified the work. After the call, stop.',
            input: {
              type: 'object',
              properties: {
                report: { type: 'string', description: 'What you changed, how you verified it, and what is still open.' },
                assumptions: { type: 'array', items: { type: 'string' }, description: 'Each decision that you made because the ticket does not give it. Use an empty list when there is none.' },
              },
              required: ['report', 'assumptions'],
            },
            options: { codemode: false },
            execute: async (input, { sessionID }) => {
              await requireMainAgent(sessionID)
              const { report, assumptions } = input as Pick<CompletedTicket, 'report' | 'assumptions'>
              declaration.complete(report, assumptions)
              return { content: 'The result is recorded. Stop now.' }
            },
          })
          tools.add({
            name: 'ask_for_help',
            description: 'Declare that you cannot complete this ticket. The section "Questions and decisions" of your instructions says when to call it. After the call, stop.',
            input: { type: 'object', properties: { reason: { type: 'string', description: 'What stops you, what you tried, and what would let the work continue.' } }, required: ['reason'] },
            options: { codemode: false },
            execute: async (input, { sessionID }) => {
              await requireMainAgent(sessionID)
              declaration.requestHelp(String((input as { reason: unknown }).reason))
              return { content: 'The request is recorded. Stop now.' }
            },
          })
          tools.add({
            name: 'park_ticket',
            description: 'Declare that you stopped at a clean point and did not complete the ticket. Call it only after a person asked you to park the ticket. After the call, stop.',
            input: { type: 'object', properties: { note: { type: 'string', description: 'The handover note for the agent that continues: what is done, what is open, what you found, and the next step.' } }, required: ['note'] },
            options: { codemode: false },
            execute: async (input, { sessionID }) => {
              await requireMainAgent(sessionID)
              declaration.park(String((input as { note: unknown }).note))
              return { content: 'The note is recorded. Stop now.' }
            },
          })
        })
      }

      await session.hook('experimental.idle', async ({ sessionID, background }) => {
        const { parentID } = await session.get({ sessionID })
        // The main agent is responsible for the work of its sub-agents.
        if (parentID) return
        // The result of a sub-agent starts the main agent again, and then this hook runs again.
        if (background.some(({ kind }) => kind === 'subagent')) return engine.skipStop()
        const messages: readonly Message[] = await session.context({ sessionID })
        const lastAnswer = lastText(messages)
        activity.setReport(lastAnswer)
        const decision = await endOfTurn(sessionID)
        if (isBlocked(decision)) {
          await session.synthetic({ sessionID, text: decision.reason })
          return
        }
        const requests = messages.flatMap(({ type, text }) => (type === 'user' && text ? [text] : []))
        const previousSynopsis = log.conversations().find(({ id }) => id === sessionID)?.synopsis
        const synopsis = await writer.write({ firstRequest: requests[0], previousSynopsis, lastRequest: requests.at(-1), lastAnswer })
        // OpenCode writes the title at the same time as the first answer, and a short session can end before it.
        const { title = requests[0]?.split('\n', 1)[0]?.slice(0, MAX_TITLE_LENGTH) } = await session.get({ sessionID })
        log.describe(sessionID, title, synopsis)
      })

      await tool.hook('execute.before', async (call) => {
        const { target } = activity.startToolCall(`${call.messageID} ${call.id}`, call.tool, call.input)
        logWork(`${call.tool} ${target}`)
        const result = await engine.beforeTool(call.tool, call.input)
        if (isBlocked(result)) throw new Error(result.reason)
      })

      await tool.hook('execute.after', async (call) => {
        activity.endToolCall(`${call.messageID} ${call.id}`, call.tool, call.input)
        if (call.status === 'completed') log.addToolCall(await mainConversation(call.sessionID), { tool: call.tool, input: call.input, result: call.result })
        const result = await engine.afterTool(call.tool, call.input)
        if (!isBlocked(result)) return
        if (call.status === 'error') call.error.message += `\n\n${result.reason}`
        else call.result = { ...call.result, content: [...contentParts(call.result), { type: 'text', text: result.reason }] }
      })

      /**
       * Each rule "allow" of an agent becomes "ask", so that the gate decides and not the file of the agent. After this,
       * OpenCode gives "allow" only for a call that a person always allows. The agents of the session type do not exist
       * during the setup, so this function runs before the first tool call.
       */
      async function askGate(): Promise<void> {
        await agent.transform((agents) => {
          for (const { id } of agents.list()) {
            agents.update(id, ({ permissions }) => {
              for (const rule of permissions) if (rule.effect === 'allow') rule.effect = 'ask'
            })
          }
        })
      }

      /** The interface shows the description. The agent reads the text in its next turn. */
      async function show(sessionID: string, text: string): Promise<void> {
        await session.synthetic({ sessionID, text, description: text, resume: false })
      }

      /** A sub-agent works for the task of the main agent. */
      async function readTask(sessionID: string): Promise<string> {
        const [first = '', ...others] = requests.get(await mainConversation(sessionID)) ?? []
        return [first, ...others.slice(-LAST_REQUESTS)].join('\n\n')
      }

      /** A block gives the agent its next message. */
      async function endOfTurn(sessionID: string): Promise<GuardrailResult> {
        // After too many blocks, the agent writes its last report. The worker does not need a result then.
        const reminder = engine.isReporting(sessionID) ? undefined : declaration?.next()
        if (reminder && isBlocked(reminder)) return reminder
        if (declaration?.isPaused()) return ALLOW
        const decision = await activity.whileChecking(() => engine.stop(sessionID))
        if (isBlocked(decision)) declaration?.reopen()
        return decision
      }

      async function requireMainAgent(sessionID: string): Promise<void> {
        const { parentID } = await session.get({ sessionID })
        if (parentID) throw new Error('Only the main agent can declare the result of the ticket. Write this in your answer to the main agent.')
      }

      /** A sub-agent has its own session, and its work belongs to the main agent. */
      async function mainConversation(sessionID: string): Promise<string> {
        const { parentID } = await session.get({ sessionID })
        return parentID ? mainConversation(parentID) : sessionID
      }

      async function recordUsage(): Promise<void> {
        for await (const { type, data } of event.subscribe({ types: ['session.usage.updated'] })) {
          if (type !== 'session.usage.updated') continue
          const { cost, tokens } = data
          activity.setUsage(data.sessionID, { cost, input: tokens.input, output: tokens.output, reasoning: tokens.reasoning, cacheRead: tokens.cache.read, cacheWrite: tokens.cache.write })
        }
      }

      /** A person wants to see the last message while the agent works. */
      async function recordTexts(): Promise<void> {
        for await (const { type, data } of event.subscribe({ types: ['session.text.ended'] })) {
          if (type !== 'session.text.ended' || data.text.trim() === '') continue
          const { parentID } = await session.get({ sessionID: data.sessionID })
          if (parentID) continue
          activity.setReport(data.text.trim())
          logWork(data.text.trim())
        }
      }

      /** For the log of a worker. In a session with a person, the interface of OpenCode uses the terminal. */
      function logWork(text: string): void {
        if (hasTicket) console.error(`[agent] ${text}`)
      }

      /** A session that a person stops has no answer, so the title must be in the log before. */
      async function recordTitles(): Promise<void> {
        for await (const { type, data } of event.subscribe({ types: ['session.renamed'] })) {
          if (type !== 'session.renamed') continue
          const { parentID } = await session.get({ sessionID: data.sessionID })
          if (!parentID) log.describe(data.sessionID, data.title, undefined)
        }
      }
    },
  }
}

interface ToolCall {
  tool: string
  input: unknown
}

interface Message {
  type: string
  /** The text of a person. */
  text?: string
  /** The parts of an answer. */
  content?: unknown
}

function lastText(messages: readonly Message[]): string {
  const content = messages.findLast(({ type }) => type === 'assistant')?.content
  const parts = Array.isArray(content) ? (content as { type: string; text?: string }[]) : []
  return parts.flatMap(({ type, text }) => (type === 'text' && text ? [text] : [])).join('\n').trim()
}

interface ToolResult {
  output?: unknown
  content?: string | readonly unknown[]
}

interface ContentPart {
  type: 'text'
  text: string
}

function contentParts({ output, content }: ToolResult): ContentPart[] {
  if (typeof content === 'string') return [{ type: 'text', text: content }]
  if (content) return content as ContentPart[]
  return output === undefined ? [] : [{ type: 'text', text: typeof output === 'string' ? output : JSON.stringify(output) }]
}
