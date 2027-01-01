# Squads

A person defines a team of agents in one file and starts them all with one command. The file gives each agent an identity and a role on the board, so that tickets go to the correct agent.

## Behavior

- `.asm/squads/<name>.squad.yml` has the key `agents`. Each entry has the name of an agent, its `session_type` with flavors, and optionally `role`, `description`, `escalate` and the settings of a [worker](worker.md).
- `board`, beside `agents`, names the light-plan board of the squad. The roles, the tickets and the `lpm` commands of all agents then use this board. A session type that names a different board stops the command.
- A squad needs a board and `lpm` only when at least one agent uses the provider for `lpm`, which is the default. With a different `provider` for each agent, `asm squad up` adds nothing to a board.
- Without a board, the provider gets the names of the squad file in `identity` and in `escalate.to`. An `escalate` that is not an agent of the file is a person. `role` and `description` then have no effect.
- `autonomy` and `permission_mode`, beside `agents`, apply to each agent without its own key. See [Autonomy](autonomy.md) and [Permission modes](permission-modes.md).
- `asm squad up` first asks one time for `apm`, if an agent has packages and the program is absent. Then it connects the missing [model accounts](model-accounts.md) of all agents. Then it asks one time for the missing [packages of the guardrails](guardrails/packages.md) of all agents.
- `asm squad up <name>` adds the agents and their roles to the board. Then it starts one worker for each agent, in the worktree with the name of the agent. `asm squad up <name> <agent>...` starts only these agents.
- A ticket or a review with a role as its assignee goes to a free agent with the role. A ticket with an agent as its assignee goes only to that agent.
- With `autonomy: auto`, a request for help goes to a person and not to the agent in `escalate`.
- `escalate` with an agent creates a help ticket for that agent. `escalate` with a person gives the ticket to the person with the flag `help`.
- All agents work on one branch for each feature. `feature_branches: true` in `provider` turns this on. See [Branch of a ticket](worker.md#branch-of-a-ticket).
- `provider` can have only `options`. The command is then `asm provider lpm`.
- Each agent is an independent process with its own OpenCode. An agent has no terminal, so the command does the logins and the installations for it.
- The agents run in the background, and the command opens the [cockpit](cockpit.md). An agent that runs already does not start a second time.
- `asm squad down <name>` stops all agents. Each one saves its changes and returns its ticket.
- Without a terminal, or with `--yes`, the command prints the lines of the agents and waits. Each line starts with the name of the agent. Ctrl+C then stops all agents, and the exit code is 1 when one of them stopped with an error.
- An agent that stops with an error does not stop the others.
- Each run of an agent has a log file. `asm` keeps the last 10 runs of each agent.
- An unknown key, session type, flavor or helper stops the command before the board changes.
- An agent and a role cannot have the same name. The board ignores the case.
- An agent stops after 8 hours without a ticket (`idle_timeout`), and agents can take one ticket 3 times (`max_turns`).
- `asm run <squad>/<agent>` runs one agent in the present folder.
- `asm` does not start a stopped agent again by itself.
- An agent that you remove from the file stays on the board.

## Code

- `src/infrastructure/tickets/squad-file.ts`, `SquadFile`: reads and checks the file, and makes the settings of a worker.
- `src/application/squad-runner.ts`, `SquadRunner`: puts the agents on the board, and starts and stops their processes.
- `src/infrastructure/tickets/roster.ts`, `Roster`: the people and the roles of the board.
- `src/entry/cli.ts`, `loadSquadWorker`: starts one agent.
- Tests: `test/squad.test.ts`, `test/squad-control.test.ts`, `test/without-lpm.test.ts`

## Rules

- Check the full file before the first change. A mistake must not leave half of a squad on the board.
- Compare full names in `Roster`. The search of `lpm` accepts the start of a name and could select a different person.
- Read `board` before the board opens. `SquadFile` thus creates its own `Roster`, and only for a squad that uses the provider for `lpm`.
- Create the worktrees one after the other. Git locks its files.
- `startWorker` sets `LPM_USER` for each agent. Without it, the `lpm` commands of the agent use the identity of the person.

## Related

- [Skills for agents](agent-skills.md): the skills with which the supervisor and the senior developer do their work.
- [Cockpit](cockpit.md): see and control the agents.
- [Project setup](project-setup.md): `asm squad new` writes the file.
- [Squad board](squad-board.md): the board, the steps of a feature and its merge.
- [Worker](worker.md): what each agent does with a ticket.
- [Worktrees](worktrees.md): the folder of each agent.
