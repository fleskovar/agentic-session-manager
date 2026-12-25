import { parse, stringify } from 'yaml'
import type { PermissionRule } from '../../domain/session.ts'

interface ConvertedAgent {
  text: string
  unknownTools: string[]
}

const OPENCODE_ACTIONS: Record<string, string> = {
  Read: 'read',
  Edit: 'edit',
  Write: 'edit',
  Bash: 'shell',
  Glob: 'glob',
  Grep: 'grep',
  Skill: 'skill',
  Agent: 'subagent',
  Task: 'subagent',
  TodoWrite: 'todowrite',
  WebFetch: 'webfetch',
  WebSearch: 'websearch',
}

/**
 * Converts the header of an agent file from the Claude Code form to the OpenCode form.
 * OpenCode ignores the full file when "tools" is a list of names, and does not delegate to an agent without a mode.
 * In OpenCode, the model of the file has priority over opencode.json, so `sessionModel` must replace it here.
 */
export function toOpenCodeAgent(text: string, sessionModel?: string): ConvertedAgent {
  const [match, yaml] = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text) ?? []
  if (match === undefined || yaml === undefined) return { text, unknownTools: [] }

  const { tools, model: fileModel, ...header } = parse(yaml) as Record<string, unknown>
  const model = sessionModel ?? fileModel
  const toolNames = parseToolNames(tools)
  const converted = {
    mode: 'subagent',
    ...header,
    // Claude Code permits short names such as "sonnet". Without a model, the agent uses the model of the session.
    ...(typeof model === 'string' && model.includes('/') ? { model } : {}),
    ...(toolNames ? { permissions: allowOnlyTools(toolNames) } : tools === undefined ? {} : { tools }),
  }
  return {
    text: `---\n${stringify(converted)}---${text.slice(match.length)}`,
    unknownTools: toolNames?.filter((name) => toAction(name) === undefined) ?? [],
  }
}

function parseToolNames(tools: unknown): string[] | undefined {
  if (typeof tools === 'string') return tools.split(',').map((name) => name.trim()).filter(Boolean)
  return Array.isArray(tools) ? tools.map(String) : undefined
}

function allowOnlyTools(toolNames: string[]): PermissionRule[] {
  const actions = toolNames.map(toAction).filter((action) => action !== undefined)
  return [
    { action: '*', resource: '*', effect: 'deny' },
    // A tools list in Claude Code does not limit the folders.
    ...[...new Set(['external_directory', ...actions])].map((action) => ({ action, resource: '*', effect: 'allow' as const })),
  ]
}

function toAction(toolName: string): string | undefined {
  const [, server, tool] = /^mcp__(.+?)__(.+)$/.exec(toolName) ?? []
  return server && tool ? `${server}_${tool}`.replace(/[^\w-]/g, '_') : OPENCODE_ACTIONS[toolName]
}
