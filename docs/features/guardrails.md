# Guardrails

A person selects checks that control the agent during a session. A failed check keeps the agent at work, so the agent cannot finish with failed tests or changed protected files.

## Behavior

- A session type lists its guardrails. Each guardrail has a folder in `.agent_sessions/guardrails/`.
- `agent session guardrails <name>` prints them. `--guardrails-disable` and `--guardrails-enable` change them for one session.
- `use: command` runs a command on the hook in `on`. An exit code that is not 0 blocks. `fix` runs first.
- `use: protected-files` restores changed files after each tool call and when the agent stops.
- `use: ./guardrail.ts` runs a function that returns `allow`, or `block` with a reason.
- After `max_blocks` consecutive blocks on `stop`, the agent writes a report, and the session ends with exit code 1.
- In an interactive session, `protected-files` also restores a change that a person makes.

## Code

- `src/guardrails/engine.ts`, `GuardrailEngine`: runs the guardrails and decides when the agent can finish.
- `src/guardrails/types.ts`, `Guardrail`: the interface for a TypeScript guardrail.
- `src/guardrails/config.ts`: reads `guardrail.yml` and the options of each built-in guardrail.
- `src/opencode/plugin.ts`, `createPlugin`: connects the engine to OpenCode.
- Tests: `test/engine.test.ts`, `test/protected-files.test.ts`, `test/guardrails.test.ts`

## Rules

- `src/guardrails/` contains no OpenCode type. A different harness must be able to use it.
- An error in a guardrail blocks. It never allows.
- The event `start` runs before OpenCode starts. OpenCode can load the plugin again during a session, and that must not record changed files as the first state.
- An unattended session fails when the guardrails did not run.

## Related

- [Agent sessions](agent-sessions.md): the session that the guardrails control.
