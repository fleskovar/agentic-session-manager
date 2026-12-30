# Permission modes

A person selects with one key which tool calls of an agent need an approval. No rule for each tool is necessary.

## Behavior

`permission_mode` has these values. The table applies to a call that no rule in `permissions` matches:

| Call | `manual` | `accept_edits` | `plan` | `auto` | `allow_all` (the default) |
| --- | --- | --- | --- | --- | --- |
| Read and search in the project, load a skill, start a sub-agent | Allowed | Allowed | Allowed | Allowed | Allowed |
| Edit in the project | Approval | Allowed | Refused | Allowed | Allowed |
| Shell commands that only read, from a fixed list | Approval | Approval | Allowed | Allowed | Allowed |
| Other shell commands, web, MCP tools, files outside the project | Approval | Approval | Refused | Judgement | Allowed |
| Read a file `.env` | Approval | Approval | Approval | Approval | Approval with a person present, else allowed |

- **Approval:** a person at the terminal gets the question of OpenCode. With nobody present, `asm` refuses the call. The agent reads the mode and the reason, and continues.
- **Judgement:** the model of `approval_model` in `.asm/config.yml` allows or refuses the call. After a refusal, a person who is present reads the reason in the chat and gets the question. With nobody present, the agent gets the reason. See [Approval model](permission-modes/approval-model.md).
- **`auto` without `approval_model`:** the command stops before the session starts, and `/mode auto` changes nothing. The message names the key.
- **Rules:** a rule in `permissions` has priority over the mode. A `deny` rule refuses also in `allow_all`. An `allow` rule needs no approval in `manual`. With `plan`, no rule permits an edit.
- **Always allow:** this answer in OpenCode stays valid for later sessions in the project.
- **Fixed list:** `ls`, `pwd`, `head`, `tail`, `wc`, and `git` with `status`, `log`, `diff`, `show`, `blame`, `rev-parse` or `branch --show-current`. A command with a redirect, a quotation mark, a `*`, a path outside the project or a file `.env` is not in the list.
- **Several commands in one call:** the strictest decision applies to the full call.
- **Sub-agents** have the mode of the main agent. The tools in an agent file limit the agent, but they do not replace an approval.
- **Change the mode:** in an open session, `/mode accept_edits` applies to the next call. The agent reads the new mode in its next turn. The command does not exist when nobody is present.
- **Plan:** the last message of the agent is the plan. `plan` also works with `--prompt`.
- **Claude Code:** `permission_mode` has no effect there, and an `allow` rule approves nothing. See [Permissions in Claude Code](claude-code/permissions.md).
- **Workers:** a worker with `manual` or `plan` stops with the reason before it takes a ticket. With `accept_edits`, it needs `allow` rules for commands, for example for the tests. With `auto`, the approval model judges them.
- **Places for the key:** the same as for [Autonomy](autonomy.md), with the option `--permission-mode`. A flavor cannot have the key.

## Limits

- A mode does not control a tool that a plugin of the session type adds, because OpenCode does not ask before such a tool.
- A mode is not a sandbox. An allowed command can do all that the person can do.
- The approval model can make a mistake, so `auto` is not a sandbox. It prevents accidents, not an attack.
- `asm stats` and `max_cost` do not include the cost of the approval model, because OpenCode does not report it.
- The provider of `approval_model` gets the requests of the person, or the ticket, and each call that the model judges.
- The guardrails and the `setup` commands run outside the session, so no mode controls them.

## Code

- `src/domain/mode-rules.ts`, `ModeRules`: the table and the fixed list.
- `src/domain/permission-rules.ts`, `PermissionRules`: the priority of the rules. Claude Code uses it too.
- `src/application/permission-gate.ts`, `PermissionGate`: the present mode, and the answer after a judgement or when nobody is present.
- `src/infrastructure/opencode/approval-judge.ts`, `ApprovalJudge`: the text for the approval model, its answer, and the earlier decisions.
- `src/infrastructure/opencode/text-model.ts`, `TextModel`: one request to a model. The synopsis uses it too.
- `src/entry/plugin.ts`, `createPlugin`: the hook `permission.evaluate`, the command `/mode`, `askGate`, and the task and the tool input for the approval model.
- `src/domain/session-control.ts`, `SessionControl`: the text about the plan, and `check` for a worker and for `auto`.
- `src/domain/control.ts`, `PERMISSION_MODES`: the values.
- `src/infrastructure/settings.ts`, `controlSettings`: the validation of the key and of the option.
- `src/application/session.ts`, `runSession`: the settings of the gate. Only `allow_all` starts OpenCode with `--auto`.
- Tests: `test/mode-rules.test.ts`, `test/permission-rules.test.ts`, `test/permission-gate.test.ts`, `test/approval-judge.test.ts`, `test/permission-modes.test.ts`, `test/worker.test.ts`, `test/config.test.ts`, `test/squad.test.ts`

## Rules

- `askGate` changes each `allow` of an agent to `ask`. Without this, the file of a sub-agent could permit a call that the mode refuses. Do not use one rule `ask` for all calls: it cancels the `deny` rules of the sub-agents.
- The hook must refuse a call itself when nobody is present. OpenCode has no question for this case.
- An answer that is not exactly `ALLOW` or `REFUSE` with a reason must count as a refusal. The same applies to no answer.
- The approval model must not get the messages of the agent or the results of its tools. They can contain text that tries to get an approval.
- The skills are in the session folder, outside the project. `readSkills` in `session.ts` permits them in each mode.
- A new command for the fixed list must not write a file or start a program with any of its options.

## Related

- [Autonomy](autonomy.md): if the agent asks or decides when a requirement is not clear.
- [Agent sessions](agent-sessions.md): the other keys of a session type.
- [Worker](worker.md): sessions with nobody present.
- [Model accounts](model-accounts.md): the account of `approval_model`.

## Details

- [Approval model](permission-modes/approval-model.md): the text for the model, the calls that it must refuse, and how `asm` reads the answer.
