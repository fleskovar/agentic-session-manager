# Project setup

A person adds ready-made session types to a project with one command. The files are copies, so the person can change them.

## Behavior

- `asm session templates` prints the ready-made session types with their models and flavors.
- `asm session list` prints the types of the project. It also names the ready-made types that the project does not have, on stderr.
- `developer`, `senior-developer`, `bug-fixer` and `software-architect` have the flavors `python`, `typescript`, `csharp`, `game-dev` and `unity`.
- `technical-product-manager`, `product-manager` and `software-architect` edit only `docs` and `GLOSSARY.md`. The skill `domain-modeling` writes the glossary in the root folder.
- All ready-made types have the same keys in the same order, and `instructions` with the role, the skills, the rules and the last message. A key with its default value is absent.
- `asm session add <name>...` copies session types and their guardrails into `.asm`, so that a person can read and change them before the first start. Without a name, it shows a numbered list.
- `asm session add` prints each new file, the `<name>.session.yml` of a type that the project has already, and the start command.
- `asm session new <name>` first adds a ready-made type that the project does not have. Without a name, it shows a numbered list with each type, alone and with each one of its flavors.
- `asm worker new <name>` creates `.asm/workers/<name>.yml` with placeholders. It stops when the file exists.
- `asm worker new <name> --interactive` asks for the session type, the agent, the helper and the cost limit. It adds a ready-made session type that the project does not have.
- `asm squad new <name> <developer type>...` writes a [squad file](squads.md) with a supervisor, a senior developer, a troubleshooter, a product manager and one developer for each session type. It also creates the session types, the guardrails, `config.yml` and the members of the board.
- A developer can have flavors. `developer+csharp+game-dev` makes the agent `csharp-game-dev-developer` with the role `C# Game Dev Developer`.
- The troubleshooter has the session type `bug-fixer`, and the product manager has `technical-product-manager`.
- The senior developer and the troubleshooter get the flavors of all developers that their session types also have.
- For a ticket of the type `test`, the senior developer has no guardrail `tests`, because the new tests must fail.
- `asm squad new` stops when a session type of the project uses `origin/main` in `setup`. Such a type is of an earlier version, and it could delete the commits of a feature.
- Developers with the same flavors get a number and share one role. An agent whose name is equal to its role gets no role.
- `asm squad new` stops when the squad file exists. To change a squad, change the file.
- `--board <path>` writes the key `board` in the new squad file, and adds the members to that board.
- `--person <id>` selects the person who decides. Without it, the tool asks, or it uses or adds "Human Supervisor".
- `config.yml` links `node_modules` and `.venv` into the worktrees when they exist and git ignores them. It does not link the board, because each agent gets `LPM_BOARD_PATH`.
- [`asm lpm init`](squad-board.md) creates the board for a squad.
- `asm squad new` stops before the first change when a name is wrong or the project has no board.
- The project is the closest folder with session types. Without one, the present folder becomes the project.
- No command replaces a file, and no command adds a person with a name that the board has. If the project has a session type with the same name, the tool uses it and copies nothing.
- The tool asks for the command of the guardrail `tests` one time for each project. It suggests the commands that it finds for Node, Python, .NET and Unity.
- `--test-command` gives the command. `--yes`, or a start without a terminal, uses the suggestion. If there is no suggestion, the command stops and writes no file.

## Code

- `src/application/project-setup.ts`, `ProjectSetup`: adds the files to a project.
- `src/infrastructure/templates.ts`, `Templates`: copies the files from the folder `templates` of the tool.
- `src/infrastructure/test-command-finder.ts`, `TestCommandFinder`: finds the test command.
- `src/infrastructure/tickets/roster.ts`, `Roster`: reads and adds the people and the roles of the board.
- `src/entry/terminal.ts`, `Terminal`: asks the questions.
- `src/entry/worker-interview.ts`, `WorkerInterview`: the questions for a worker file.
- Tests: `test/setup.test.ts`

## Rules

- The folder `templates` has the layout of a project, so the functions for the settings of a project also check the templates.
- Ask each question before the first copy. A command that stops must leave no file.

## Related

- [Agent sessions](agent-sessions.md): the session that starts from the files.
- [Guardrails](guardrails.md): the checks that the tool copies.
- [Squads](squads.md): the file that `asm squad new` writes.
- [Worker](worker.md): the program that uses the worker file.
