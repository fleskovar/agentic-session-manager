# Project setup

A person adds ready-made session types to a project with one command. The files are copies, so the person can change them.

## Behavior

- `agent session templates` prints the ready-made session types with their models and flavors.
- `agent session list` prints the types of the project. It also names the ready-made types that the project does not have, on stderr.
- `developer`, `senior-developer`, `bug-fixer` and `software-architect` have the flavors `python`, `typescript`, `csharp`, `game-dev` and `unity`.
- `technical-product-manager`, `product-manager` and `software-architect` edit only `docs` and `GLOSSARY.md`. The skill `domain-modeling` writes the glossary in the root folder.
- All ready-made types have the same keys in the same order, and `instructions` with the role, the skills, the rules and the last message. A key with its default value is absent.
- `agent session add <name>...` copies session types and their guardrails into `.agent_sessions`, so that a person can read and change them before the first start. Without a name, it shows a numbered list.
- `agent session add` prints each new file, the `<name>.session.yml` of a type that the project has already, and the start command.
- `agent session new <name>` first adds a ready-made type that the project does not have. Without a name, it shows a numbered list with each type, alone and with each one of its flavors.
- `agent worker new <name>` creates `.agent_sessions/workers/<name>.yml` with placeholders. It stops when the file exists.
- `agent worker new <name> --interactive` asks for the session type, the agent, the helper and the cost limit. It adds a ready-made session type that the project does not have.
- `agent squad new <developer type>...` adds a supervisor, a senior developer and one developer for each name. It creates the session types, the guardrails, the worker files, `config.yml` and the people on the board. Then it prints the start commands.
- A developer can have flavors. `developer+csharp+game-dev` makes the worker `csharp-game-dev-developer` and the role `C# Game Dev Developer`.
- The senior developer gets the flavors of all developers that its session type also has. A later call does not change its worker file.
- The same developer type two times makes two developers. A later call with a different type adds a developer to the squad.
- `--person <id>` selects the person who decides. Without it, the tool asks, or it uses or adds "Human Supervisor".
- `config.yml` links `node_modules` and `.venv` into the worktrees when they exist and git ignores them.
- `agent squad new` stops before the first change when a name is wrong or the project has no board.
- The project is the closest folder with session types. Without one, the present folder becomes the project.
- No command replaces a file, and no command adds a person with a name that the board has. If the project has a session type with the same name, the tool uses it and copies nothing.
- The tool asks for the command of the guardrail `tests` one time for each project. It suggests the commands that it finds for Node, Python, .NET and Unity.
- `--test-command` gives the command. `--yes`, or a start without a terminal, uses the suggestion. If there is no suggestion, the command stops and writes no file.

## Code

- `src/application/project-setup.ts`, `ProjectSetup`: adds the files to a project.
- `src/infrastructure/templates.ts`, `Templates`: copies the files from the folder `templates` of the tool.
- `src/infrastructure/test-command-finder.ts`, `TestCommandFinder`: finds the test command.
- `src/infrastructure/tickets/roster.ts`, `Roster`: reads and adds the people of the board.
- `src/entry/terminal.ts`, `Terminal`: asks the questions.
- `src/entry/worker-interview.ts`, `WorkerInterview`: the questions for a worker file.
- Tests: `test/setup.test.ts`

## Rules

- The folder `templates` has the layout of a project, so the functions for the settings of a project also check the templates.
- Ask each question before the first copy. A command that stops must leave no file.

## Related

- [Agent sessions](agent-sessions.md): the session that starts from the files.
- [Guardrails](guardrails.md): the checks that the tool copies.
- [Worker](worker.md): the program that uses the worker file.
