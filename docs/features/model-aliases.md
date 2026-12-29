# Model aliases

A person gives names to models in one file, and the session types use the names. To try a different model, the person changes one line, and the session types stay the same.

## Behavior

- `.asm/models.yml` contains one alias in each line, for example `high_intelligence: claude-agent/opus#high`. The value has the form `provider/model` or `provider/model#effort`.
- The tool finds the file without a setting. A project without the file works as before.
- An alias works in each place that accepts a model:
  - `model` and `opencode.agents.<name>.model` of a session type
  - `route` of a worker file or of a squad file
  - the file of `--overrides-file`
  - `synopsis_model` and `approval_model` in `.asm/config.yml`
- A text with `/` is a model. A text without `/` is an alias.
- An `effort` in the same file as the alias has priority over the effort of the alias.
- An alias in a route or in an overrides file replaces the model of the session type. The effort of the alias replaces the effort too.
- An unknown alias stops the command with exit code 1. The message names the file, the key and the available aliases. For a squad, this occurs before the board changes.
- `asm stats` shows the real model. After a change of an alias, the session type gets a second row, so a person can compare the two models.
- The tool reads the file when a session, a worker or a squad starts. A worker that runs keeps its models.

## Code

- `src/domain/model-aliases.ts`, `ModelAliases`: replaces the aliases.
- `src/infrastructure/settings.ts`, `loadModelAliases`: reads and checks the file. `loadSessionType`, `applyOverrides` and `loadProjectConfig` use it.
- `src/infrastructure/tickets/worker-file.ts`, `loadWorker`, and `src/infrastructure/tickets/squad-file.ts`, `SquadFile`: the aliases of the routes.
- Tests: `test/model-aliases.test.ts`

## Rules

- Replace the alias when the tool reads the file that contains it. All later code then sees only real models, for example the check of the accounts and the policy for the providers.
- An alias cannot name a different alias. A reader finds the model with one step.
- The aliases of a squad come from the same place as its session types. The agents use worktrees, so a change must be in the branch that they start from.

## Related

- [Agent sessions](agent-sessions.md): the session types that use the aliases.
- [Session statistics](statistics.md): the comparison of two models.
- [Model accounts](model-accounts.md): the login that a different provider can need.
