# Keep the skills of a workspace session outside the project

A session type stays active in a checkout while a person works in Claude Code. `asm` installs its skills and sub-agents in a folder below the home folder of the person. It lists that folder in the private settings of the project. Thus no file that the team shares changes, and the end of the workspace session deletes one folder. Claude Code also loads the skills in this way when a person starts it from VS Code.

## Considered options

- **Install in `.claude/` with `apm`.** This is the usual method. It changes `apm.yml` and `apm.lock.yaml`, which the team shares. It also puts the skills of the session next to the skills of the project. When two skills have the same name, `apm` installs only one.
- **Start Claude Code with the option `--add-dir`.** This changes no file. But a person who uses the VS Code extension does not start Claude Code with a command.
- **Copy the files into `.claude/` without `apm`.** `asm` must then find out for each file if it can delete it. A mistake deletes work of the person.

## Consequences

- Claude Code 2.1.349 or later is necessary, and the project must be a git repository.
- Claude Code loads skills only from a folder that the person trusts. `asm` records the trust for this one folder in the state file of Claude Code. The person selected the session type, so a second question is not necessary.
- A skill of the session with the same name as a skill of the project gets a prefix. The two skills stay available.
