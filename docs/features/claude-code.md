# Sessions in Claude Code

A person uses a session type in Claude Code, in the terminal or in VS Code. `asm` installs the skills, the sub-agents and the instructions of the type, and removes them later. The files of the project do not change.

## Behavior

- `asm claude session new <name>` makes a session type the workspace session of this checkout. Without a name, select it from a list. The name can have flavors, for example `developer+python`.
- The command does not start Claude Code. Start a new conversation to use the change. An open conversation keeps its earlier instructions.
- A checkout has one workspace session. Each worktree has its own.
- `new` replaces the active type. The same name installs it again, with the present files of the type.
- `new` first installs the packages and runs the `setup` commands. When one of them fails, the earlier type stays active and complete.
- When a command stops before its end, for example after a crash, the next `new` or `end` removes all that it left.
- One `asm claude session` command runs at a time on a computer. A second one prints a message and waits.
- `asm claude session end` removes all that `asm` installed, and puts the earlier values of the settings back.
- `asm claude session status` prints the active type. It also reports an incomplete change, a missing setting and a missing trust.
- `end` and `new` keep each value that a person changed, and name it. They keep a copy of each changed file, and print its path.
- `new` stops before the first change when a requirement is missing, and prints all of them. It needs a git repository, Claude Code 2.1.349 or later, and `apm` for a type with packages.
- `new` also stops when git tracks or tracked `.claude/settings.local.json`, when a settings file is not valid, or when the project has its own folder `.claude/rules/asm-session`.
- Git ignores the settings file that `asm` created. When it contains settings of the person after `end`, the file stays and git still ignores it.
- When the project and the session have a skill with the same name, both stay available. The skill of the session has a prefix, for example `developer:review`.
- `autonomy` works as in a session of OpenCode, but only as an instruction.

| Place | Content |
| --- | --- |
| `~/.asm/claude/<checkout>/` | The packages, the record of all changes, and the copies in `kept/` |
| `.claude/settings.local.json` | The folder with the skills and the sub-agents |
| `.claude/rules/asm-session/` | The instructions of the packages and of the session type |
| `.git/info/exclude` | The two paths above, so that git ignores them. A settings file that existed before gets no line |
| `~/.claude.json` | The trust for the folder with the skills |

### Not available now

`new` prints one line for each key of the session type that has no effect. These are `model`, `effort`, `project_assets`, `permission_mode`, `opencode`, `guardrails`, `permissions`, `mcp` and `board`.

## Code

- `src/entry/claude-commands.ts`, `ClaudeCommands`: the three commands.
- `src/application/workspace-session.ts`, `WorkspaceSession`: the requirements, the start and the end.
- `src/infrastructure/claude/claude-configuration.ts`, `ClaudeConfiguration`: what a session type means for Claude Code. Add a new setting here.
- `src/infrastructure/claude/claude-code.ts`, `ClaudeCode`: the version of the program and the places of its files.
- `src/infrastructure/json-file.ts`, `JsonFile`: writes single values in a file of a person, and puts the earlier values back.
- `src/infrastructure/repository.ts`, `Repository`: `hide` and `show` change `.git/info/exclude`.
- Tests: `test/claude-session.test.ts`, `test/claude-session-change.test.ts`, `test/json-file.test.ts`

## Rules

- Write the record before the first change, and remove it last. Without it, `end` cannot remove an incomplete session.
- Each step of the removal must work a second time, because a command can stop after it. `test/claude-session-change.test.ts` stops the commands before each change of a file.
- Hold the lock during each change. The file `~/.asm/claude/commands.lock` is empty and stays, because a different command can wait for it.
- Change `~/.claude.json` only through `ClaudeCode.state()` or `ClaudeCode.file()`. They hold the lock of Claude Code, so no change of a different program is lost.
- Record the trust only for the folder that `asm` created. The person decides about the project: Claude Code asks this question at the first start. Until then, it ignores the skills of the session and prints no warning.
- The name of the package folder becomes the prefix of a skill. Do not give it a random name.
- A relative link in a rule starts from the package. `asm` changes it to a full path, because the rule moves to a different folder.
- `asm` never changes `CLAUDE.md` or a file that git tracks. See [the decision](../adr/0001-workspace-session-outside-the-project.md).

## Related

- [Agent sessions](agent-sessions.md): the same session types in OpenCode.
- [Project setup](project-setup.md): `new` copies a ready-made type that the project does not have.
- [Skills for agents](agent-skills.md): the skills of `asm` itself for Claude Code, independent of a session type.
