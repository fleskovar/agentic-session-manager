# Guardrails in Claude Code

The guardrails of a session type also run in Claude Code. The same `guardrail.ts` works in the two programs without a change.

## When a guardrail runs

| Hook of the guardrail | Moment in Claude Code | Effect of a block |
| --- | --- | --- |
| `start` | Before the first message of a conversation gets to the agent | Claude Code refuses each message and shows the reason, until the guardrail passes |
| `before-tool` | Before a tool call | The call does not happen, and the agent reads the reason |
| `after-tool` | After a tool call, also after one that failed | The agent reads the reason with the result |
| `stop` | After each answer of the agent, also when it changed no file | The agent gets the reason and continues |

- `asm claude session new` prints the active guardrails for each hook, and the guardrails of the project that are not active. `status` prints the active ones.
- `--guardrails-enable` and `--guardrails-disable` change the guardrails, as in a session of OpenCode.
- `new` offers to install the packages that a guardrail needs. It stops when the file of a guardrail does not load.
- A change in `guardrail.ts` applies at the next hook. For a change in `guardrail.yml` or in the session type, run `new` again.
- The tool guardrails also check the calls of sub-agents. The end of a sub-agent does not start the `stop` guardrails.

## Blocks and errors

- After `max_blocks` blocks in sequence, the agent writes a report and stops. You then read which guardrails fail. A new message starts the count again.
- `asm` sets `CLAUDE_CODE_STOP_HOOK_BLOCK_CAP` to `0`. If not, Claude Code stops the agent after 8 blocks. An open conversation does not get this variable.
- A guardrail that throws an error blocks, and the agent reads the error.
- A guardrail that gives no result in its time limit blocks. The default is `60m`. To change it, add this key to the session type:

  ```yaml
  claude:
    guardrail_timeout: 10m    # a number with s, m or h
  ```

- When `asm` cannot run the guardrails, it refuses the message or the tool call and shows the error. It cannot refuse the end of an answer in that case, so the agent stops and you read the error.
- The hooks have the absolute paths of Node and of `asm`. After an update of Node or a move of `asm`, run `new` again.

## Conversations and worktrees

- Each conversation has its own records: the state of the guardrails and the number of blocks. A conversation that continues later keeps them. `new` and `end` delete them.
- An open conversation without records runs the `start` guardrails at its next message or tool call.
- In a worktree without its own session, the guardrails of the main checkout run and check the files of the worktree.
- In a worktree with its own session, only its guardrails run. This also applies when the agent enters the worktree during a conversation.
- When the agent works in a different repository, the guardrails check the checkout of the session.

## Limits

- The start folder of a conversation decides which hooks exist. When the session of the start folder has only `before-tool` guardrails, no `stop` guardrail runs in a worktree that the agent enters.
- In a linked worktree, start Claude Code in the top folder. In a subfolder, Claude Code does not read the settings of the worktree.
- The time limit cannot stop a guardrail that never gives control back, for example an endless loop or `execSync`. Claude Code stops such a hook 10 minutes after the limits of all guardrails. To run a command, use `context.run`.
- The key `disableAllHooks` in the settings of Claude Code turns off all guardrails and permission rules. `new` and `status` tell you.
- Each hook starts a process, which adds approximately 0.1 seconds to a tool call. The hook before a tool call always exists, because it also checks [the permissions](permissions.md). `asm` writes each other hook only when a guardrail needs it.

## Code

- `src/entry/claude-hook.ts`: Claude Code starts this file for each hook.
- `src/application/conversation-guard.ts`, `ConversationGuard`: selects the session, the project folder and the records, and gives the answer.
- `src/infrastructure/claude/hook-call.ts`, `HookCall`: translates the events, the tool names and the input names between Claude Code and OpenCode.
- `src/infrastructure/claude/claude-configuration.ts`, `ClaudeConfiguration`: the entries in the settings.
- `src/infrastructure/process-lock.ts`, `ProcessLock`: one hook of a conversation runs at a time.
- Tests: `test/claude-hooks.test.ts`, `test/hook-call.test.ts`, and `test/shared-guardrail.test.ts` for one guardrail in the two programs

## Rules

- `claude-hook.ts` prints only its answer. A guardrail can print text, and that text must go to the error output. If not, Claude Code ignores the block.
- Do not block the `Stop` event for an error of `asm` itself. No guardrail counts these blocks, so the agent would never stop.
- Claude Code starts the hooks of the main checkout and of the worktree when a person starts it in the worktree. Only one of them must run the guardrails. `CLAUDE_PROJECT_DIR` has the start folder.
- Claude Code starts the hooks of parallel tool calls at the same time. Read and write the records only with the lock.
- Keep the imports of `claude-hook.ts` small, because each tool call loads them.
