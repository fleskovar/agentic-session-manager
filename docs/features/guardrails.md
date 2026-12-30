# Guardrails

A person selects checks that control the agent during a session. A failed check keeps the agent at work, so the agent cannot finish with failed tests or changed protected files.

## Behavior

- A session type lists its guardrails. An entry is a folder in `.asm/guardrails/` or a built-in check.
- An entry can have [options](guardrails/session-options.md). One session can use a guardrail more than one time, with different options.
- [`priority`](guardrails/session-options.md#priority) sets the order of the guardrails on each hook. A guardrail does not run after the failure of one with a lower number.
- `asm session guardrails <name>` prints them for each hook, in the order in which they run. `--guardrails-disable` and `--guardrails-enable` change them for one session.
- `use: command` runs a command on the hook in `on`. On `start`, it runs after the `setup` commands, and a failure stops the start. An exit code that is not 0 blocks. `fix` runs first.
- `use: protected-files` restores changed files after each tool call and when the agent stops.
- `use: coverage-floor`, `python-tests`, `csharp-tests` and `cdec` are described in [Built-in checks](guardrails/built-in-checks.md).
- The tool checks the [packages](guardrails/packages.md) of the guardrails when a session, a worker or a squad starts, and offers to install what is missing.
- `asm guardrails install` and `asm guardrails prune` install and delete the packages for all guardrails of the project. `--yes` skips the question.
- `use: ./guardrail.ts` runs a function that returns `allow`, or `block` with a reason.
- After `max_blocks` consecutive blocks on `stop`, the agent writes a report, and the session ends with exit code 1.
- The guardrails also run in Claude Code, after `asm claude session new`. See [Guardrails in Claude Code](claude-code/guardrails.md).
- In an interactive session, `protected-files` also restores a change that a person makes.

## Code

- `src/application/guardrail-engine.ts`, `GuardrailEngine`: runs the guardrails and decides when the agent can finish.
- `src/infrastructure/guardrails/built-in-guardrail.ts`, `BuiltInGuardrail`: the parent of the six built-in guardrails. `registry.ts` has the list.
- `src/infrastructure/guardrails/test-guardrail.ts`, `TestGuardrail`: the parent of `PythonTests` and `CSharpTests`.
- `scripts/guardrail-index.ts`, `GuardrailIndex`: writes the guardrail index.
- `src/domain/guardrail.ts`, `Guardrail`: the interface for a TypeScript guardrail.
- `src/infrastructure/guardrails/guardrail-catalog.ts`, `GuardrailCatalog`: finds the guardrails of a session, and checks `guardrail.yml` and the options.
- `src/application/guardrail-packages.ts`, `GuardrailPackages`: the check at the start, `install` and `prune`.
- `src/infrastructure/packages/`, `PackageManager`: `PythonPackages` with `PyprojectFile`, and `NpmPackages`.
- `src/entry/plugin.ts`, `createPlugin`: connects the engine to OpenCode. `src/entry/claude-hook.ts` connects it to Claude Code.
- Tests: `test/engine.test.ts`, `test/protected-files.test.ts`, `test/guardrails.test.ts`, `test/guardrail-catalog.test.ts`, `test/built-in-guardrails.test.ts`, `test/dependencies.test.ts`, `test/guardrail-packages.test.ts`, `test/guardrail-index.test.ts`, `test/shared-guardrail.test.ts`

## Rules

- Give a guardrail one independent logic. For a different language with a different logic, write a second check.
- `src/infrastructure/guardrails/` contains no OpenCode type. A different harness must be able to use it.
- Give each built-in guardrail and each option a text with `.describe()`. Without it, `npm run docs` and `npm test` fail.
- An error in a guardrail blocks. It never allows.
- Keep the number of blocks and the state on the disk. In Claude Code, each hook is a new process.
- A guardrail that did not run keeps its number of blocks. If not, two checks that fail in turn would never end the session.
- The event `start` runs before OpenCode starts. OpenCode can load the plugin again during a session, and that must not record changed files as the first state.
- An unattended session fails when the guardrails did not run.
- `prune` deletes only packages that the tool added. It must never delete a package of the project.
- Read a changed `pyproject.toml` as TOML before you write it. The file belongs to the user.
- Without a guardrail that has packages, the check runs no program. A session must not become slower.

## Related

- [Guardrail index](../guardrails.md): each guardrail that comes with the tool, with its options. `npm run docs` writes it from the code.
- [Agent sessions](agent-sessions.md): the session that the guardrails control.

## Details

- [Options in a session type](guardrails/session-options.md): the forms of an entry, the names and the limits.
- [Built-in checks](guardrails/built-in-checks.md): options and limits of `coverage-floor`, `python-tests`, `csharp-tests` and `cdec`.
- [Packages](guardrails/packages.md): where a guardrail lists its packages, what the tool writes in `pyproject.toml`, and the limits.
