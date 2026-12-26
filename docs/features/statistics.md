# Session statistics

A person sees how much each session type and model costs, and how often it fails. This helps to compare models, skills and guardrails.

## Behavior

- Each session that starts OpenCode adds one JSON line to `~/.local/state/agentic-session-manager/sessions.jsonl`. `XDG_STATE_HOME` changes the folder.
- A record contains the session type, the model, the effort, the ticket, the duration, the exit code, the cost and the tokens. It also counts the tools, the skills, the sub-agents and the guardrail results.
- A record contains no prompt and no answer. It contains the path of the project.
- `asm stats` prints one row for each session type and model. A session type with flavors has its own row, for example `developer+python`. `FAILED` counts sessions with an error, a failed guardrail or a request for help.
- The cost comes from the prices that OpenCode knows. A custom provider without prices has the cost 0.
- The totals include sub-agents and the request for the session title.

## Code

- `src/infrastructure/records.ts`, `saveRecord`, `statisticsTable`: the file and the totals.
- `src/infrastructure/opencode/activity.ts`, `ActivityLog`: collects the data in the OpenCode plugin.
- Tests: `test/worktree.test.ts`

## Related

- [Agent sessions](agent-sessions.md): the sessions that make the records.
