const TOOLS: Record<string, string> = {
  Read: 'read',
  Edit: 'edit',
  Write: 'write',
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

/** The action in a permission rule. OpenCode has one permission for the tools "edit" and "write". */
export function toAction(tool: string): string {
  return tool === 'write' ? 'edit' : tool
}

/** The name in OpenCode of a tool of Claude Code. Nothing when OpenCode has no such tool. */
export function toOpenCodeTool(name: string): string | undefined {
  const [, server, tool] = /^mcp__(.+?)__(.+)$/.exec(name) ?? []
  return server && tool ? `${server}_${tool}`.replace(/[^\w-]/g, '_') : TOOLS[name]
}
