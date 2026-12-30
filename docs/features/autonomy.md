# Autonomy

A person selects with one key if an agent asks or decides when a requirement is not clear. An agent can thus work alone when nobody is present.

## Behavior

| `autonomy` | A person is at the terminal | In a worker |
| --- | --- | --- |
| `ask` (the default) | The agent asks with the tool `question` of OpenCode | The agent calls `ask_for_help`, and `escalate` applies |
| `auto` | The agent decides, and names each assumption in its last message | The agent decides, and the comment on the ticket names each assumption |

- With `auto`, the agent of a worker calls `ask_for_help` only when it cannot do the work. The ticket then gets a comment and the flag `help`. No other agent gets it, and the worker takes the next ticket.
- With each value, a failed guardrail, `ticket_timeout` and a missing result use `escalate`.
- The first of these places with the key selects the value:
  1. The option `--autonomy` of `asm session new` and `asm run`
  2. A matching `route` of the worker or of the agent in the squad
  3. The worker file, or the agent in the squad file
  4. The squad file, beside `agents`
  5. The session type, or the file of `--overrides-file`
- A session with `--prompt` always works as `auto`, because nobody can answer. `--prompt` with `--autonomy ask` stops the command.
- `asm squad up` does not accept `--autonomy`. Write the key in the squad file.
- A flavor cannot have the key.
- The agent has the tool `question` only with `ask` and a person at the terminal.
- In Claude Code, a person is always present. The name of the tool is `AskUserQuestion`, and `auto` removes it.

## Code

- `src/domain/session-control.ts`, `SessionControl`: the rules that the agent reads, and the permission that removes the tool `question`.
- `src/domain/control.ts`: the values and the key, `ControlSettings`.
- `src/infrastructure/settings.ts`, `controlSettings`, `parseControl`: the validation of the key and of the option.
- `src/application/session.ts`, `runSession`: adds the rules as the last instructions of the session.
- `src/application/worker.ts`, `prepareSessions`, `WaitForPerson`: the order of the places, and a ticket that waits for a person.
- Tests: `test/session-control.test.ts`, `test/worker.test.ts`, `test/session.test.ts`, `test/config.test.ts`, `test/squad.test.ts`

## Rules

- Only `SessionControl` tells an agent when to ask. Do not write such a rule in the text of a worker, a session type or a skill of `asm`. Two texts could contradict each other.
- The rules for `auto` have priority over a skill that tells the agent to ask a person. Many skills of other packages do this.
- With `auto`, no agent helps a different agent. A help ticket would start one more agent for a problem that only a person can solve.

## Related

- [Permission modes](permission-modes.md): which tool calls need an approval.
- [Worker](worker.md): the result of a ticket, and `escalate`.
- [Agent sessions](agent-sessions.md): the other keys of a session type.
- [Squads](squads.md): the key for all agents of a squad.
