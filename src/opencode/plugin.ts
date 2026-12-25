import type { Plugin } from '@opencode/plugin'
import { GuardrailEngine } from '../guardrails/engine.ts'

type PluginDefinition = Parameters<typeof Plugin.define>[0]

/** Connects the guardrails to the hooks of OpenCode. The session folder contains a file that calls this function. */
export function createPlugin(engineFolder: string): PluginDefinition {
  return {
    id: 'agent-sessions',
    async setup({ session, tool }) {
      const engine = await GuardrailEngine.load(engineFolder)

      await session.hook('experimental.idle', async ({ sessionID, background }) => {
        const { parentID } = await session.get({ sessionID })
        // The main agent is responsible for the work of its sub-agents.
        if (parentID) return
        // The result of a sub-agent starts the main agent again, and then this hook runs again.
        if (background.some(({ kind }) => kind === 'subagent')) return engine.skipStop()
        const decision = await engine.stop(sessionID)
        if (decision.action === 'continue') await session.synthetic({ sessionID, text: decision.message })
      })

      await tool.hook('execute.before', async (call) => {
        const result = await engine.beforeTool(call.tool, call.input)
        if (result.verdict === 'block') throw new Error(result.reason)
      })

      await tool.hook('execute.after', async (call) => {
        const result = await engine.afterTool(call.tool, call.input)
        if (result.verdict === 'allow') return
        if (call.status === 'error') call.error.message += `\n\n${result.reason}`
        else call.result = { ...call.result, content: [...contentParts(call.result), { type: 'text', text: result.reason }] }
      })
    },
  }
}

type ToolResult = { output?: unknown; content?: string | readonly unknown[] }
type ContentPart = { type: 'text'; text: string }

function contentParts({ output, content }: ToolResult): ContentPart[] {
  if (typeof content === 'string') return [{ type: 'text', text: content }]
  if (content) return content as ContentPart[]
  return output === undefined ? [] : [{ type: 'text', text: typeof output === 'string' ? output : JSON.stringify(output) }]
}
