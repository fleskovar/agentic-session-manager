# Agent sessions

A person starts an OpenCode agent with the model, the assets and the permissions of a session type. The project files do not change, except the [conversation index](conversations.md). Thus a person can try a new set of assets without risk to the present set.

## Behavior

- `asm session list` prints the session types of the closest project folder.
- `asm session new <name>` opens the OpenCode interface. `--prompt` does one task and exits.
- `instructions` in `<name>.session.yml` is a text for the agent. The agent gets it with each value of `project_assets`.
- Each session type is one file, `.asm/session_types/<name>.session.yml`. A file in the old layout, `<name>/session.yml`, stops each command. The message gives the command that moves the file.
- `flavors` in the file contains more settings for a language or a domain. `asm session new developer+csharp+game-dev` adds two flavors. The base comes first, then the flavors in the written order.
- A flavor can have `description`, `instructions`, `apm`, `apm_commands`, `mcp`, `permissions`, `setup` and `guardrails`. The last permission rule that matches decides, so a flavor can allow what the base denies.
- The settings folder of the earlier version, `.agent_sessions`, stops each command that needs settings. The message gives the command that moves it to `.asm`. No command creates a second folder.
- An unknown flavor stops the command, and the message lists the flavors of the type.
- A relative path in `apm` starts from the folder `session_types`.
- `apm_commands` lists the commands with which tools install their own agent packages, for example `cdec apm install`. They run in the session folder, before `apm install` and `apm compile`. The project gets no file. A command that fails stops the start.
- `board` names the folder with the light-plan board. Without it, the session uses `LPM_BOARD_PATH`, and then the board of the main checkout. A relative path starts from the project folder of the main checkout.
- The agent, its MCP servers, its commands and its guardrails get the board in the variable `LPM_BOARD_PATH`. A copy of the board in a worktree has no effect.
- The folder `session_types/<name>/plugins` contains OpenCode plugins. A type without plugins needs no folder. The session loads each `.ts` and `.js` file directly in this folder.
- OpenCode ignores a plugin with an error, and the session continues. The cause is in `~/.local/share/opencode/log/opencode.log`.
- `project_assets` selects the project assets that the agent sees: `none`, `instructions` (the default) or `all`.
- The values `none` and `instructions` also hide the personal skills of the user.
- `opencode.agents.<name>.model` selects the model of a sub-agent, for example `anthropic/claude-haiku-5-5` or `anthropic/claude-opus-5-6#high`. It has priority over the model in the agent file of a package.
- `model` and the model of a sub-agent can also be a [model alias](model-aliases.md).
- A sub-agent without a model uses the model and the effort of the session.
- If the model of a sub-agent is not available, its task fails and the main agent gets the error. The session continues.
- If the session type has packages and the program `apm` is absent, the tool first shows the address of `apm` and asks "Try again?". The person installs it in a second terminal, and the same command continues. Without a terminal, the command stops. `asm run` and `asm squad up` do the same, also for the packages of a `route`.
- Before the start, the tool connects the missing [model accounts](model-accounts.md). Then it offers to install the missing [packages of the guardrails](guardrails/packages.md).
- `autonomy` selects if the agent asks or decides when a requirement is not clear. See [Autonomy](autonomy.md).
- `permission_mode` selects which tool calls need an approval. See [Permission modes](permission-modes.md).
- `setup` commands run in the project folder before the agent. A command that fails stops the start.
- `--overrides-file` replaces the full value of each key that the file contains, after the flavors.
- The tool deletes the session folder at the end. `--keep` keeps it.
- At the end, the tool adds the conversation to the [conversation index](conversations.md).
- Sessions can run at the same time. The first session on a computer creates the OpenCode database, and other sessions wait for it.
- An invalid file, an unknown name, a missing account, a missing package or a model that is not available gives exit code 1.

## Code

- `src/entry/cli.ts`: arguments and output.
- `src/infrastructure/settings.ts`, `loadSessionType`, `applyOverrides`: files and validation.
- `src/domain/session-reference.ts`, `SessionReference`: reads the name with its flavors and adds their settings.
- `src/application/session.ts`, `runSession`: session folder, OpenCode configuration and process.
- `src/domain/session-models.ts`, `SessionModels`: the models of the session and of its sub-agents.
- `src/application/agent-package.ts`, `AgentPackage`: waits for `apm` before the logins (`prepare`), writes `apm.yml` and runs `apm_commands`, `apm install` and `apm compile`.
- `src/infrastructure/tickets/board-location.ts`, `BoardLocation`: finds the board and sets `LPM_BOARD_PATH`.
- `src/infrastructure/opencode/database.ts`, `prepareDatabase`: creates the OpenCode database with a lock.
- `src/infrastructure/opencode/agent-file.ts`, `toOpenCodeAgent`: conversion of Claude Code agent files.
- Tests: `test/missing-apm.test.ts`, `test/config.test.ts`, `test/agent-file.test.ts`, `test/session.test.ts`, `test/board.test.ts`, `test/rename.test.ts`

## Rules

- The session permits only the providers that `<name>.session.yml` names. Without this rule, OpenCode can send the code to a different provider. The agent file of a package cannot add a provider.
- Refuse a value that OpenCode ignores, for example the model `haiku`, which is not an alias and has no provider. The sub-agent would use the model of the session without a warning.
- With `project_assets: all`, an agent file of the project keeps its own model. The tool does not change project files.
- A flavor has no model, no board, no OpenCode settings and no key `claude`. Two flavors could contradict each other, and the tool could not select one.
- Run `apm_commands` after `apm.yml` exists, because these commands change that file and read the target from it. Run them before `apm compile`, or their instructions are absent.
- Stop when `board` names a folder without a board. A search in the folders above could find a different board.
- Load a plugin of a session type from its original file. A copy could not import the files beside it.
- Write each `deny` rule as a permission and as a policy. An agent file can override a permission, but not a policy.
- A Claude Code tool with no equivalent stays denied. A guess can give an agent more access than its author permitted.
- The end-to-end tests use a fake model and a blocked proxy. They must not call a real provider.
