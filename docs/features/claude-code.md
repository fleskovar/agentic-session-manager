# Sessions in Claude Code

A person uses a session type in Claude Code, in the terminal or in VS Code. `asm` installs the skills, the sub-agents, the instructions, the MCP servers, the guardrails and the permission rules of the type, and removes them later. The files of the project do not change.

## Behavior

- `asm claude session new <name>` makes a session type the workspace session of this checkout. Without a name, select it from a list. The name can have flavors, for example `developer+python`.
- The command does not start Claude Code. Start a new conversation to use the change. An open conversation keeps its earlier instructions.
- A checkout has one workspace session. Each worktree has its own.
- `new` replaces the active type. The same name installs it again, with the present files of the type.
- `new` first installs the packages and runs the `setup` commands. When one of them fails, the earlier type stays active and complete.
- When a command stops before its end, for example after a crash, the next `new` or `end` removes all that it left.
- One `asm claude session` command runs at a time on a computer. A second one prints a message and waits.
- `asm claude session end` removes all that `asm` installed, and puts the earlier values of the settings back.
- When a worktree goes away without `end`, the next `new` or `end` in the repository removes what its session left. Until then, its MCP servers stay in all worktrees.
- `asm claude session status` prints the active type. It also reports an incomplete change, a missing setting and a missing trust.
- `end` and `new` keep each value that a person changed, and name it. They keep a copy of each changed file, and print its path.
- `new` stops before the first change when a requirement is missing, and prints all of them. It needs a git repository, Claude Code 2.1.349 or later, and `apm` for a type with packages.
- `new` also stops when git tracks or tracked `.claude/settings.local.json`, when a settings file is not valid, or when the project has its own folder `.claude/rules/asm-session`.
- Git ignores the settings file that `asm` created. When it contains settings of the person after `end`, the file stays and git still ignores it.
- When the project and the session have a skill with the same name, both stay available. The skill of the session has a prefix, for example `developer:review`.
- `claude.subagent_model` selects the model of the sub-agents, and `claude.background_model` selects the model for small internal work. See [Smaller models](#smaller-models).
- `board` names the light-plan board, as in a session of OpenCode. Without the key, `asm` uses `LPM_BOARD_PATH`, and then the board of the main checkout. The conversation, the package commands and the `setup` commands get it in `LPM_BOARD_PATH`.
- The MCP servers of the type and of its packages are private to the person. `.mcp.json` does not change. See [MCP servers](#mcp-servers).
- `new` and `status` print the MCP servers that the session added, and the variables that it sets.
- The guardrails run in the hooks of Claude Code. See [Guardrails in Claude Code](claude-code/guardrails.md).
- The rules in `permissions` apply to each tool call, but `allow` approves nothing. The agent cannot change its own session. See [Permissions in Claude Code](claude-code/permissions.md).
- `autonomy` works as in a session of OpenCode. With `auto`, the agent has no tool `AskUserQuestion`.

| Place | Content |
| --- | --- |
| `~/.asm/claude/<checkout>/` | The packages, the record of all changes, the records of the guardrails, and the copies in `kept/` |
| `.claude/settings.local.json` | The folder with the skills and the sub-agents, the hooks, the variables and the tools that the agent does not have |
| `.claude/rules/asm-session/` | The instructions of the packages and of the session type |
| `.git/info/exclude` | The two paths above, so that git ignores them. A settings file that existed before gets no line |
| `~/.claude.json` | The trust for the folder with the skills, and the MCP servers. With `CLAUDE_CONFIG_DIR`, this file is in that folder |

### Smaller models

```yaml
claude:
  subagent_model: haiku                 # sets CLAUDE_CODE_SUBAGENT_MODEL
  background_model: claude-haiku-5-5    # sets ANTHROPIC_DEFAULT_HAIKU_MODEL
```

- The values are model names of Claude Code. The aliases of `models.yml` do not apply. OpenCode ignores the key `claude`.
- A sub-agent whose file has the key `model` keeps that model. A model that Claude selects when it starts a sub-agent also has priority.
- `background_model` also changes what the name `haiku` means, for example in `subagent_model` and in the command `/model`.
- `background_model` needs the full name of a model. Claude Code sends an alias such as `sonnet` to the server without a change, and the request fails. `asm` refuses it.
- A variable stays in an open conversation until it starts again.
- A command that you run in a conversation has the variables of its session. Thus `asm claude session new` in a conversation can keep `LPM_BOARD_PATH`, when the new type has no key `board`. Run it in a different terminal.

### MCP servers

- Claude Code has one list of private servers for all worktrees of a repository. Thus a conversation in a different worktree also gets the servers of the session, also when that worktree has no session.
- When two worktrees use the same server, it stays until the last of their sessions ends.
- When the person already has a private server with the same name, that server stays. `new` prints a warning with the name. This applies to a server for the project and to a server for all projects.
- When a session in a different worktree has a different server with the same name, the first server stays. `new` prints the same warning.
- A server of the session has priority over a server with the same name in `.mcp.json`. After `end`, Claude Code uses the server in `.mcp.json` again.
- A reference such as `${API_TOKEN}` stays a reference in all files. Claude Code reads the variable when it starts the server.
- `asm` needs `apm` for a type with MCP servers, but not the command `claude`.

### Not available now

`new` prints one line for each part of the session type that has no effect. These are `model`, `effort`, `project_assets`, `permission_mode`, `opencode` and the OpenCode plugins.

## Code

- `src/entry/claude-commands.ts`, `ClaudeCommands`: the three commands.
- `src/application/workspace-session.ts`, `WorkspaceSession`: the requirements, the start and the end.
- `src/infrastructure/workspace-records.ts`, `WorkspaceRecords`: reads and writes the record of a session.
- `src/infrastructure/claude/claude-configuration.ts`, `ClaudeConfiguration`: what a session type means for Claude Code. Add a new setting here.
- `src/infrastructure/claude/claude-code.ts`, `ClaudeCode`: the version of the program and the places of its files.
- `src/infrastructure/json-file.ts`, `JsonFile`: writes single values in a file of a person, and puts the earlier values back.
- `src/infrastructure/repository.ts`, `Repository`: `hide` and `show` change `.git/info/exclude`. `mainCheckout` finds the main checkout, also for a submodule.
- Tests: `test/claude-session.test.ts`, `test/claude-session-change.test.ts`, `test/json-file.test.ts`

## Rules

- Write the record before the first change, and remove it last. Without it, `end` cannot remove an incomplete session.
- Each step of the removal must work a second time, because a command can stop after it. `test/claude-session-change.test.ts` stops the commands before each change of a file.
- Hold the lock during each change. The file `~/.asm/claude/commands.lock` is empty and stays, because a different command can wait for it.
- Change `~/.claude.json` only through `ClaudeCode.state()` or `ClaudeCode.file()`. They hold the lock of Claude Code, so no change of a different program is lost.
- Two sessions with the same MCP server must have the same `JsonEdit` in their records. `end` compares the records to find out if a different session uses the server.
- Claude Code stores the private servers for the main checkout. For a submodule, it uses the folder of the submodule. For a worktree of a submodule, it uses the folder in `.git/modules`, as `git worktree list` prints it.
- When the folder of a checkout does not exist, `asm` removes its session. This also applies to a worktree on a disk that is not connected. Run `new` there again when the disk is back.
- Record the trust only for the folder that `asm` created. The person decides about the project: Claude Code asks this question at the first start. Until then, it ignores the skills of the session and prints no warning.
- The name of the package folder becomes the prefix of a skill. Do not give it a random name.
- A relative link in a rule starts from the package. `asm` changes it to a full path, because the rule moves to a different folder.
- `asm` never changes `CLAUDE.md` or a file that git tracks. See [the decision](../adr/0001-workspace-session-outside-the-project.md).

## Related

- [Guardrails](guardrails.md): how to select and write them.
- [Agent sessions](agent-sessions.md): the same session types in OpenCode.
- [Project setup](project-setup.md): `new` copies a ready-made type that the project does not have.
- [Skills for agents](agent-skills.md): the skills of `asm` itself for Claude Code, independent of a session type.

## Details

- [Guardrails in Claude Code](claude-code/guardrails.md): the events, the time limit, the records of a conversation, worktrees and limits.
- [Permissions in Claude Code](claude-code/permissions.md): the effect of each rule, the files that the agent cannot change, and limits.
