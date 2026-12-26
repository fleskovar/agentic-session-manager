import { dirname } from 'node:path'
import type { Plugin } from '@opencode/plugin'
import { GuardrailEngine } from '../application/guardrail-engine.ts'
import { isBlocked } from '../domain/guardrail.ts'
import { ActivityLog } from '../infrastructure/opencode/activity.ts'

type PluginDefinition = Parameters<typeof Plugin.define>[0]

/** Connects the guardrails to the hooks of OpenCode. The session folder contains a file that calls this function. */
export function createPlugin(engineFolder: string): PluginDefinition {
  return {
    id: 'agentic-session-manager',
    async setup({ session, tool, event }) {
      const engine = await GuardrailEngine.load(engineFolder)
      const activity = new ActivityLog(dirname(engineFolder))
      void recordUsage()

      if (engine.canAskForHelp) {
        await tool.transform((tools) => {
          tools.add({
            name: 'ask_for_help',
            description: 'Stop the work on this task and give it to a more senior agent or person. Use it only when you cannot complete the task, for example because a requirement is not clear or an access is missing. After the call, stop.',
            input: { type: 'object', properties: { reason: { type: 'string', description: 'What stops you, what you tried, and what would let the work continue.' } }, required: ['reason'] },
            options: { codemode: false },
            execute: async (input) => {
              engine.requestHelp(String((input as { reason: unknown }).reason))
              return { content: 'The request is recorded. Stop now.' }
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
        activity.setReport(lastText(await session.context({ sessionID })))
        const decision = await engine.stop(sessionID)
        if (isBlocked(decision)) await session.synthetic({ sessionID, text: decision.reason })
      })

      await tool.hook('execute.before', async (call) => {
        const result = await engine.beforeTool(call.tool, call.input)
        if (isBlocked(result)) throw new Error(result.reason)
      })

      await tool.hook('execute.after', async (call) => {
        activity.addToolCall(call.tool, call.input)
        const result = await engine.afterTool(call.tool, call.input)
        if (!isBlocked(result)) return
        if (call.status === 'error') call.error.message += `\n\n${result.reason}`
        else call.result = { ...call.result, content: [...contentParts(call.result), { type: 'text', text: result.reason }] }
      })

      async function recordUsage(): Promise<void> {
        for await (const { type, data } of event.subscribe({ types: ['session.usage.updated'] })) {
          if (type !== 'session.usage.updated') continue
          const { cost, tokens } = data
          activity.setUsage(data.sessionID, { cost, input: tokens.input, output: tokens.output, reasoning: tokens.reasoning, cacheRead: tokens.cache.read, cacheWrite: tokens.cache.write })
        }
      }
    },
  }
}

interface Message {
  type: string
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
