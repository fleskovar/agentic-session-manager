# Permissions in Claude Code

The rules in `permissions` of a session type also work in Claude Code. More rules prevent that the agent changes its own session.

## The rules of the session type

The last rule that matches a tool call decides, as in OpenCode. The effect `allow` is different:

| Effect | In OpenCode | In Claude Code |
| --- | --- | --- |
| `deny` | The call does not happen | The same. The agent reads the name of the session type and the refused part of the call |
| `ask` | You get a question | You get a question, also when Claude Code would not ask, for example in the mode `bypassPermissions` |
| `allow` | The call needs no approval | The rule approves nothing. The permission mode and the rules of Claude Code decide |

- An `allow` rule still makes an exception from an earlier `deny` or `ask` rule. For example, `edit *` with `deny` and then `edit docs/*` with `allow` permits only changes in `docs`.
- A rule has the tool names and the path form of OpenCode, so one session type works in the two programs. `edit` applies to the tools `Edit`, `Write` and `NotebookEdit`. `shell` applies to `Bash`, `PowerShell` and `Monitor`.
- A path in the project starts from the project folder. In a worktree, it starts from the project folder of the worktree. A different path is absolute, and the rules for `external_directory` also apply to it.
- `asm` checks each part of a shell command. Thus `git push *` also matches `cd app && git push`. The strictest effect applies to the full call.
- When a rule has the effect `ask` and a guardrail blocks the call, the guardrail has priority. You get no question.
- In a run with `claude -p`, nobody can answer a question, so Claude Code refuses the call.
- The rules also apply to the calls of sub-agents.
- A change of `permissions` in the session type applies after `asm claude session new`.

## The files of the session

While a session is active, the agent cannot do these actions, also with an `allow` rule:

- Run `asm claude session new` or `asm claude session end`. The agent can run `status`.
- Edit a `.claude/settings.local.json` or the folder `.claude/rules/asm-session`.
- Edit the folder `~/.asm/claude`.
- Edit the file of the active session type, or the folder of an active guardrail in `.asm/guardrails`.

The agent can write a new guardrail and a different session type. They have no effect until you run `new`.

## Questions of the agent

With `autonomy: auto`, the agent does not have the tool `AskUserQuestion`. `asm` adds the tool to `permissions.deny` in `.claude/settings.local.json`, and `end` removes it.

## Limits

- The rules prevent accidents. They are not a sandbox. A shell command can change a protected file, and a command such as `sh -c "git push"` can go around a rule.
- The rules for `external_directory` do not apply to shell commands.
- Claude Code combines the settings of a worktree and of the main checkout when you start it in the worktree. When the session of the main checkout has `autonomy: auto`, the agent in the worktree has no tool for questions either.
- Four ready-made session types, for example `developer`, refuse `lpm task done`, because a guardrail closes the ticket in a worker. In Claude Code, close the ticket yourself.

## Code

- `src/application/conversation-guard.ts`, `ConversationGuard`: checks the rules before the guardrails.
- `src/domain/permission-rules.ts`, `PermissionRules`: selects the rule. The permission modes of OpenCode use it too.
- `src/infrastructure/claude/hook-call.ts`, `HookCall.resources`: gives the action and the resource of a call in the form of OpenCode.
- `src/infrastructure/claude/shell-command.ts`, `ShellCommand`: finds the parts of a shell command.
- `src/infrastructure/claude/claude-configuration.ts`, `ClaudeConfiguration.protection`: the rules for the files of the session.
- Tests: `test/claude-hooks.test.ts`, `test/hook-call.test.ts`, `test/permission-rules.test.ts`

## Rules

- Do not write the rules in the settings of Claude Code. There, `deny` always has priority over `allow`, so an exception such as `docs/*` has no effect.
- Keep the rules for the files of the session in a different list. They need absolute paths, and no rule of a session type can replace them.
- Give the agent the reason of each refusal. Without it, the agent tries the same call again.
