# Permission modes

A person selects with one key which tool calls of an agent need an approval. No rule for each tool is necessary.

## Behavior

`permission_mode` has these values. The table applies to a call that no rule in `permissions` matches:

| Call | `manual` | `accept_edits` | `plan` | `allow_all` (the default) |
| --- | --- | --- | --- | --- |
| Read and search in the project, load a skill, start a sub-agent | Allowed | Allowed | Allowed | Allowed |
| Edit in the project | Approval | Allowed | Refused | Allowed |
| Shell commands that only read, from a fixed list | Approval | Approval | Allowed | Allowed |
| Other shell commands, web, MCP tools, files outside the project | Approval | Approval | Refused | Allowed |
| Read a file `.env` | Approval | Approval | Approval | Approval with a person present, else allowed |

- **Approval:** a person at the terminal gets the question of OpenCode. With nobody present, `asm` refuses the call. The agent reads the mode and the reason, and continues.
- **Rules:** a rule in `permissions` has priority over the mode. A `deny` rule refuses also in `allow_all`. An `allow` rule needs no approval in `manual`. With `plan`, no rule permits an edit.
- **Always allow:** this answer in OpenCode stays valid for later sessions in the project.
- **Fixed list:** `ls`, `pwd`, `head`, `tail`, `wc`, and `git` with `status`, `log`, `diff`, `show`, `blame`, `rev-parse` or `branch --show-current`. A command with a redirect, a quotation mark, a `*`, a path outside the project or a file `.env` is not in the list.
- **Several commands in one call:** the strictest decision applies to the full call.
- **Sub-agents** have the mode of the main agent. The tools in an agent file limit the agent, but they do not replace an approval.
- **Change the mode:** in an open session, `/mode accept_edits` applies to the next call. The agent reads the new mode in its next turn. The command does not exist when nobody is present.
- **Plan:** the last message of the agent is the plan. `plan` also works with `--prompt`.
- **Workers:** a worker with `manual` or `plan` stops with the reason before it takes a ticket. With `accept_edits`, it needs `allow` rules for commands, for example for the tests.
- **Places for the key:** the same as for [Autonomy](autonomy.md), with the option `--permission-mode`. A flavor cannot have the key.

## Limits

- A mode does not control a tool that a plugin of the session type adds, because OpenCode does not ask before such a tool.
- A mode is not a sandbox. An allowed command can do all that the person can do.
- The guardrails and the `setup` commands run outside the session, so no mode controls them.

## Code

- `src/domain/mode-rules.ts`, `ModeRules`: the table, the fixed list, and the priority of the rules.
- `src/application/permission-gate.ts`, `PermissionGate`: the present mode, and the answer when nobody is present.
- `src/entry/plugin.ts`, `createPlugin`: the hook `permission.evaluate`, the command `/mode`, and `askGate`.
- `src/domain/session-control.ts`, `SessionControl`: the text about the plan, and `check` for a worker.
- `src/domain/control.ts`, `PERMISSION_MODES`: the values.
- `src/infrastructure/settings.ts`, `controlSettings`: the validation of the key and of the option.
- `src/application/session.ts`, `runSession`: the settings of the gate. Only `allow_all` starts OpenCode with `--auto`.
- Tests: `test/mode-rules.test.ts`, `test/permission-gate.test.ts`, `test/permission-modes.test.ts`, `test/worker.test.ts`, `test/config.test.ts`, `test/squad.test.ts`

## Rules

- `askGate` changes each `allow` of an agent to `ask`. Without this, the file of a sub-agent could permit a call that the mode refuses. Do not use one rule `ask` for all calls: it cancels the `deny` rules of the sub-agents.
- The hook must refuse a call itself when nobody is present. OpenCode has no question for this case.
- The skills are in the session folder, outside the project. `readSkills` in `session.ts` permits them in each mode.
- A new command for the fixed list must not write a file or start a program with any of its options.

## Related

- [Autonomy](autonomy.md): if the agent asks or decides when a requirement is not clear.
- [Agent sessions](agent-sessions.md): the other keys of a session type.
- [Worker](worker.md): sessions with nobody present.
