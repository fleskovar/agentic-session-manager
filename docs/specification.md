# Specification

This document gives the requirements of `asm` and the format of its files. The tests name the requirements that they check, for example `S4`.

## 1. Purpose

`asm` is a command-line tool. It starts an OpenCode agent on a project with a selected set of skills, sub-agents, MCP servers and guardrails. The project folder does not change. The set comes from a temporary folder.

## 2. Terms

| Term | Meaning |
| --- | --- |
| Session type | A YAML file that names the model, the permissions, the agent package and the guardrails of a session. |
| Session | One run of a session type. Each session has its own temporary folder. |
| Workspace session | A session type that stays active in one checkout of a project until a person ends it or changes it. It applies to many conversations. |
| Conversation | One exchange of messages between a person and an agent. Claude Code calls it a session. |
| Session folder | The temporary folder of one session. OpenCode reads its configuration from this folder. |
| Agent package | The skills, sub-agents, instructions and MCP servers that `apm` installs into the session folder. |
| Guardrail | A check that runs at a fixed point of the session and returns `allow` or `block`. |
| Worker | A loop that gets tickets from a provider and runs one new session for each ticket. |
| Provider | A command that gives tickets to a worker and records their results. |
| Escalation | The transfer of a ticket that a worker cannot finish to a different agent or person. |

## 3. Decisions

| Topic | Decision |
| --- | --- |
| Scope | Interactive sessions, guardrails, and a worker with an `lpm` provider. |
| Work queue | `lpm` is an optional program in the `PATH`. It is not a package of the tool. A different provider command replaces it. |
| Harness | OpenCode V2, through its CLI, at a pinned version. The two modes start OpenCode in the same way. |
| Claude Code | A session type can stay active in a checkout for Claude Code. `asm` does not start Claude Code. See 5.12. The decision record is [Keep the skills of a workspace session outside the project](adr/0001-workspace-session-outside-the-project.md). |
| Language | TypeScript on Node. |
| Guardrail logic | TypeScript functions with no OpenCode types, and a `command` guardrail that needs only YAML. |
| Project assets | Configurable for each session type. The default hides project assets and keeps the project instructions. |
| Ticket state | The worker changes it through the provider. The agent does not. |
| Workspace | The current folder. `--worktree` selects a new git worktree. |
| Git | One local commit for each finished ticket. The worker program never pushes. An agent can push when its session type allows it. |
| Pull requests | Not a part of the tool. The ready-made guardrail `review-done` merges an approved feature into the local `main`. No agent pushes. |
| Unfinished work | The worker commits it to a local branch and returns to a clean state. |
| Permissions | `permission_mode` selects which tool calls need an approval. With the default, `allow_all`, a tool call is allowed unless a rule denies it. |

## 4. Files

```text
.asm/
├─ config.yml                      paths of external tools
├─ models.yml                      names for models
├─ conversations/                  the index of the conversations. asm writes it, and git ignores it
├─ guardrails/<name>/guardrail.yml  and, if necessary, guardrail.ts
├─ session_types/<name>.session.yml
└─ workers/<name>.yml
```

### 4.1 The file of a session type

```yaml
description: Writes and tests code
instructions: |               # optional: text for the agent
  Write a test for each behaviour.
model: anthropic/claude-sonnet-5-6
effort: high                  # an OpenCode model variant
claude:                       # optional: only for Claude Code. See 5.12
  subagent_model: haiku
project_assets: instructions  # what the agent gets from the project: none | instructions (default) | all
apm:                          # the dependencies block of apm.yml
  - fleskovar/agent_assets/packages/software-developer
apm_commands: [cdec apm install]  # optional: commands with which tools install their own packages
mcp: []
board: ../plan                # optional: the folder with the light-plan board
permissions:
  - { action: shell, resource: "git push *", effect: deny }
autonomy: ask                 # ask: asks when a requirement is not clear. auto: decides, and reports each assumption
permission_mode: allow_all    # manual | accept_edits | plan | auto | allow_all: which tool calls need an approval
setup:                        # commands that run in the project folder
  - npm ci
guardrails: [tests, protected-tests]
opencode:                     # more OpenCode settings, for example a custom provider
  agents:                     # the model of each sub-agent. Without a model, it uses the model of the session
    explore: { model: anthropic/claude-haiku-5-5 }
flavors:                      # settings that a session adds only when a person selects the flavor
  python:                     # keys: description, instructions, apm, apm_commands, mcp, permissions, setup, guardrails
    instructions: Load the skill testing-python before you write code.
    apm: [fleskovar/agent_assets/packages/software-developer-python]
```

### 4.2 guardrail.yml

```yaml
use: command                  # a built-in guardrail, or ./guardrail.ts
on: stop                      # start | stop | before-tool | after-tool
max_blocks: 3
priority: 0                   # the lowest number runs first on each hook
options:
  run: npm test
dependencies:               # packages in the project
  python: ["ruff>=0.9"]
  npm: [eslint]
```

### 4.3 Worker file

```yaml
session_type: developer       # with flavors: developer+python+game-dev
identity: RS-2                # the agent on the board
provider: { command: [asm, provider, lpm], options: {} }
board: ../plan                # optional: the folder with the light-plan board
poll_interval: 30s
idle_timeout: 30m             # the worker exits after this time without a ticket
ticket_timeout: 60m
max_cost: 40                  # optional: US dollars for one run of the worker
max_turns: 3                  # optional: how often agents can take one ticket
commit: true
autonomy: ask                 # optional: ask | auto. The default is the value of the session type
permission_mode: allow_all    # optional: accept_edits | auto | allow_all. The default is the value of the session type
escalate: { to: RS-3, kind: agent, support_ticket: false }  # kind: agent | person
guardrails: { disable: [], enable: [] }
route:                        # ticket metadata to session parameters
  - when: { type: bug }
    set: { effort: high }
```

### 4.4 Squad file

`.asm/squads/<name>.squad.yml` defines the agents of a squad:

```yaml
description: Builds the web shop
board: ~/boards/shop          # optional: the light-plan board of all agents
autonomy: auto                # optional: for each agent without its own key
permission_mode: allow_all    # optional: for each agent without its own key
agents:
  ada:                        # the person on the board, the worktree and the branch
    role: Python Developer    # optional: the role on the board that this agent covers
    description: general code # optional: the board shows it
    session_type: developer+python
    escalate: grace           # optional: another agent of the file, or a person on the board
```

An agent can also have each key of a worker file, except `identity`. The defaults are `idle_timeout: 8h`, `max_turns: 3` and the provider for `lpm`. Without this provider, the squad needs no board, and `role` and `description` have no effect.

### 4.5 Model aliases

`.asm/models.yml` gives names to models. The names are your choice. Each place that accepts a model also accepts an alias:

```yaml
high_intelligence: claude-agent/opus#high   # provider/model#effort
cheap: opencode/deepseek-v4.1-flash         # provider/model
```

### 4.6 Project configuration

`.asm/config.yml` has the settings that all session types share. These keys select the models for the conversation index and for the permission mode `auto`:

```yaml
synopsis_model: cheap         # optional: a model or an alias. The default is the model of the session
approval_model: cheap         # a model or an alias. The permission mode auto needs it, and there is no default
```

## 5. Requirements

### 5.1 Sessions

- **S1.** `asm session list` prints each session type and its description.
- **S2.** `asm session new <name>` creates the session folder, installs the agent package, runs `setup`, and starts OpenCode in the project folder.
- **S3.** The tool writes no file in the project folder, except the index of the conversations, and files that `setup` commands or guardrails write. After your agreement, it also writes the packages of the guardrails in `pyproject.toml` or `package.json`.
- **S4.** `project_assets: none` hides project skills, sub-agents, plugins, MCP servers and instructions. `instructions` hides the same assets, but loads the root `AGENTS.md`, or `CLAUDE.md` if there is no `AGENTS.md`. These two values also hide the personal skills of the user. `all` hides no project asset.
- **S5.** Each session has a different folder. Two sessions of one project can run at the same time.
- **S6.** The tool deletes the session folder when the session ends. `--keep` keeps it.
- **S7.** An invalid file stops the start. The message names the file, the key and the valid values.
- **S8.** The session uses only the providers that `<name>.session.yml` names, in `model` and in the models of `opencode.agents`. If the model of a sub-agent is not available, its task fails. If the model of the session is not available, a worker and a session with `--prompt` fail. In the terminal, OpenCode can use a different model of these providers, also a free one. The tool says this and asks before the start. The tool never selects a different model.
- **S22.** The tool permits the free models of OpenCode, and they need no account. The user decides, and can turn them off with the variable `OPENCODE_DISABLE_FREE_MODELS=1`. The documents name the risk.
- **S13.** `opencode.agents.<name>.model` selects the model of a sub-agent, in the form `provider/model` or `provider/model#effort`. It has priority over the model in the agent file of a package.
- **S9.** `--overrides-file` (`-of`) merges a YAML file over the session type. `--guardrails-disable` and `--guardrails-enable` change the guardrails of one session.
- **S11.** `--prompt <text>` does one task with no person present, then exits. The worker uses the same path.
- **S12.** No agent file can override a `deny` rule of the session type.
- **S10.** `asm session guardrails <name>` lists the guardrails of a session type for each hook, in the order in which they run.
- **S14.** `instructions` is a text for the agent, in addition to the instructions of the packages and of the project.
- **S15.** A session loads each `.ts` and `.js` file in the folder `session_types/<name>/plugins` as an OpenCode plugin. It does not load the plugins of other session types.
- **S16.** A file in the old layout, `session_types/<name>/session.yml`, stops each command that reads the session types. The message gives the command that moves the file.
- **S17.** `<name>+<flavor>` selects a flavor, and `<name>+<flavor>+<flavor>` selects several. This text works in each place that accepts a session type. The session uses the base settings, then adds the lists and the instructions of each flavor in the written order. A repeated package, MCP server or guardrail counts one time.
- **S18.** A flavor cannot set `model`, `effort`, `project_assets`, `opencode` or `board`. An unknown flavor stops the command before a file changes. An overrides file and a route of a worker apply after the flavors.
- **S19.** `apm_commands` run in the session folder, after the tool writes `apm.yml` and before `apm install` and `apm compile`. The commands of the base run first, and a repeated command runs one time. A command that fails stops the start.
- **S20.** `board` in a squad file, a worker file or a session type names the light-plan board. A worker file or a squad file has priority over the session type. Without the key, the tool uses `LPM_BOARD_PATH`, and then the board of the main checkout. A relative path starts from the project folder of the main checkout.
- **S21.** The agent, its MCP servers, its commands, its guardrails and the provider get this board in `LPM_BOARD_PATH`. A path without a board stops the command. A route and a flavor cannot name a board.

### 5.2 Guardrails

- **G1.** A guardrail receives an event and its options. It returns `allow`, or `block` with a reason. The agent reads the reason.
- **G2.** `stop` runs when the agent is ready to finish. A `block` keeps the agent at work. `before-tool` can prevent a tool call. `after-tool` can add text to the result.
- **G3.** A guardrail that throws an error blocks. It does not allow by accident.
- **G4.** After `max_blocks` consecutive blocks on `stop`, the session ends as failed. The default is 3. An interactive session shows the guardrail that fails. A worker escalates the ticket.
- **G5.** A guardrail can keep state for the duration of a session.
- **G6.** All `stop` guardrails with the same priority run, and the agent receives all reasons in one message.
- **G7.** `asm guardrails install` installs the dependencies of the guardrails after confirmation. `asm guardrails prune` offers to delete dependencies that no guardrail needs. The tool deletes only dependencies that it installed.
- **G8.** A built-in guardrail names its own packages. An entry in `dependencies` replaces the built-in entry for the same package. A package with a wrong version is missing.
- **G9.** The start of a session, a worker or a squad checks the packages of the guardrails that it uses. With a terminal, the tool asks and installs them. Without a terminal, the start stops, and the message names the command.
- **G10.** The tool lists the Python packages that it installed in the dependency group `guardrails` of `pyproject.toml`. It changes no other value of the file.
- **G11.** An entry in `guardrails` is a name, or `use` with an optional `name` and `options`. These options replace those of `guardrail.yml`. A session can use one guardrail more than one time with different names.
- **G12.** `priority` is a whole number in an entry of `guardrails` or in `guardrail.yml`. The entry has priority over the file, and the default is 0. On each hook, the lowest number runs first. After a failure, guardrails with a higher number do not run, and they keep their number of blocks. `protected-files` always runs first and accepts no `priority`.

| Built-in guardrail | Behaviour |
| --- | --- |
| `command` | Runs a command. An exit code that is not 0 blocks, and the end of the output is the reason. An optional `fix` command runs first. |
| `protected-files` | Restores changed files that match a list, and tells the agent that the change is forbidden. It keeps the content that each file had at the start of the session, also when that content was not committed. |
| `coverage-floor` | Blocks when the coverage is more than X points below the value at the start of the session. |
| `python-tests` | Runs only the Python tests that the changes affect. It uses `pytest-testmon`. |
| `csharp-tests` | Runs only the C# test projects that the changes affect. It uses the project references in `.csproj` files. |
| `cdec` | Runs `cdec check`, with parameters for the rule files and for duplicate code. |

Tests, linters and type checkers are examples of the `command` guardrail.

### 5.3 Worker

- **W1.** `asm session new <name> --worker <file>` starts a worker. `asm run <file>` does the same with the session type in the file.
- **W2.** The worker calls the provider with one of the operations `next`, `complete` or `fail`. The cockpit calls the optional operations `list` and `release`. The input is one JSON object on stdin. The output is one JSON object on stdout.
- **W3.** `next` claims a ticket and returns `id`, `title`, `prompt` and `metadata`, or returns `{"ticket": null}`.
- **W4.** The worker calls `complete` only after the agent declares the result and all `stop` guardrails allow.
- **W5.** Each ticket gets a new session.
- **W6.** The worker does not start in a folder that has uncommitted changes. The message suggests `--worktree`.
- **W7.** On failure, the worker commits the changes to `agent/<ticket>-attempt-<n>`, restores the start state, and calls `fail` with the reason and the branch.
- **W8.** The `lpm` provider escalates to an agent with a comment, a new assignee and the status `ready`. It does not flag the ticket, because `lpm` does not offer flagged tickets.
- **W9.** The `lpm` provider escalates to a person with the same comment and assignee, and flags the ticket with the reason `help`.
- **W10.** With `support_ticket: true`, the provider creates a new ticket for the escalation target. The original ticket waits for it.
- **W11.** `idle_timeout` and Ctrl+C stop the worker. Ctrl+C does not lose the changes of the current ticket.
- **W12.** The agent of a worker can call the tool `ask_for_help` with a reason. The session ends, the `stop` guardrails do not run, and the worker escalates the ticket. A2 has the exception.
- **W13.** A session error that no guardrail caused returns the ticket to the queue and stops the worker with exit code 1. Thus a model provider that is not available does not escalate all tickets.
- **W14.** The agent of a worker can commit. With `commit: false`, the session denies `git commit`. The worker always restores changes in `.asm/`, except the index of the conversations. It denies `git push`, unless a rule of the session type names `git push`.
- **W15.** The `lpm` provider gives a finished feature or epic to its assignee as a review. When the review adds a ticket, the feature stays open, and the review starts again after that ticket.
- **W16.** With `max_turns`, a ticket that agents took more often starts no session and waits for a person. The count starts again after a person clears the flag.
- **W17.** With `max_cost`, the worker stops after the ticket that reaches this cost. A session without a cost gives a warning.
- **W18.** The agent of a worker declares the result with the tool `complete_ticket` or `ask_for_help`. An agent that stops without a result gets a reminder, 3 times at most. Then the worker escalates the ticket. When a `stop` guardrail blocks, the agent must declare the result again.
- **W19.** The report of a completed ticket contains the assumptions of the agent. It also says when no file changed.
- **W20.** The agent of a worker does not have the tool `question`, because nobody can answer.
- **W21.** Only the main agent can declare the result. A sub-agent gets an error.
- **W22.** The `lpm` commands of an agent have the identity of its worker file or of its squad file.
- **W23.** The `setup` commands and the guardrails of a worker get the id of the ticket in `ASM_TICKET`. The ready-made guardrails `ticket-start`, `ticket-done` and `review-done` use it. They record the start of the work, check the conditions of the ticket with `lpm`, and close it after all other guardrails pass. They do nothing in a session without a ticket or without a board. `ticket-start` fires no action, because the agent does not see its output.
- **W24.** The ready-made guardrail `ticket-actions` runs the due actions of the ticket with `lpm`, after the other checks pass and before the ticket closes. The agent gets each prompt and the output of each command, and all guardrails run again. An action whose command nobody approved does not run, and the ticket goes to a person.
- **W25.** When the first call of the provider fails, the worker stops with exit code 1. When a later call of `next` fails, the worker tries again.
- **W26.** The `lpm` provider approves the commands of the conditions of a ticket before it takes the ticket. It fires no action.
- **W27.** When `next` returns a `branch` with a name and a base, the worker does the ticket on that branch. It creates an absent branch from the base. After the ticket, it goes back to its own branch.
- **W28.** The branch gets one commit for each ticket, also when the agent made its own commits. The author name is the `identity` of the worker.
- **W29.** While a different worktree uses the branch, the worker keeps the ticket and tries again after each `poll_interval`. After `idle_timeout`, it returns the ticket and stops with exit code 1.
- **W30.** A ticket that fails leaves its branch as it was.
- **W31.** With the option `feature_branches: true`, the `lpm` provider returns the branch `feature/<id>` for a feature and for each ticket in it. The base is `main`.
- **W32.** The `lpm` provider does not take a ticket that has the default status of the board, when the board has a different ready status. The ready status is the option `ready_status`, or `ready`.
- **W33.** When all `stop` guardrails allowed the declared result, the worker completes the ticket, also when Ctrl+C or `ticket_timeout` stops the session after that. While a guardrail still checks the result, W11 applies.
- **W34.** The `lpm` provider does not open a closed ticket again when a session fails without unsaved changes. When the changes are only in a separate branch, the ticket goes back to the queue.

### 5.3.1 Autonomy

- **A1.** With `autonomy: ask`, the agent asks when a requirement is not clear and the answer changes the work. It asks the person at the terminal, or calls `ask_for_help` in a worker. This is the default.
- **A2.** With `autonomy: auto`, the agent decides and reports each assumption. In a worker, it calls `ask_for_help` only when it cannot do the work. The ticket then gets a comment and the flag `help`, and no other agent gets it. The other failures use `escalate`.
- **A3.** Each session has one text about questions. Only an agent with `ask` and a person at the terminal has the tool `question`.
- **A4.** A session with `--prompt` works as `auto`. `--prompt` with `--autonomy ask` is an error.
- **A5.** The first of these places with the key selects the value: the option, the route, the worker file or agent, the squad, the session type. A flavor cannot have the key.

### 5.3.2 Permission modes

- **M1.** `permission_mode` decides a tool call that no rule matches. The table in [Permission modes](features/permission-modes.md) gives the decision for each value. The default is `allow_all`.
- **M2.** A rule in `permissions` has priority over the mode, and the last rule that matches decides. With `plan`, an edit is refused also with an `allow` rule.
- **M3.** A call that a person always allows needs no new approval. With `plan`, an edit stays refused.
- **M4.** `plan` allows a shell command only from a fixed list of commands that read. For several commands in one call, the strictest decision applies.
- **M5.** A call that needs an approval becomes a question to the person at the terminal. With nobody present, it is refused, and the agent gets the mode and the reason. Only `allow_all` permits the call when nobody is present.
- **M6.** A sub-agent has the mode of the main agent. An agent file cannot permit a call that the mode refuses.
- **M7.** In an open session, `/mode <value>` changes the mode for the next call. The person and the agent get a message. A value that does not exist changes nothing.
- **M8.** An agent that starts with `plan` reads that its last message is the plan. In each mode, it can read the files of its skills.
- **M9.** The option `--permission-mode` and the key have the same places and the same order as in A5. A flavor cannot have the key.
- **M10.** A worker with `manual` or `plan` stops with the reason before it takes a ticket.
- **M11.** With `auto`, the model of `approval_model` judges a call that no rule and no cell "Allowed" or "Approval" of the table decides. The model gets the requests of the person or the ticket, the project folder and the exact call. It does not get the text of a file that a tool writes, or the messages of the agent.
- **M12.** Only a clear approval allows the call. A refusal, no answer or an answer that `asm` cannot read refuses it. A person who is present then reads the reason and gets the question. With nobody present, the agent gets the reason.
- **M13.** An identical call for the same requests uses the earlier decision. A judgement without an answer is not kept.
- **M14.** Without `approval_model`, a session with `auto` does not start, and `/mode auto` changes nothing. The message names the key. A project with `approval_model` needs the account of its provider for each session.

### 5.4 Worktrees

- **T1.** `asm worktree new <name>` creates a git worktree. The key `worktree` in `config.yml` lists the paths to `link`, the paths to `copy` and the commands to `run`.
- **T2.** `--no-link` copies nothing and links nothing. It runs the `install` commands and the `run` commands. The `install` commands run only here, because `npm ci` would delete the packages of the project through a link. Use it for an independent environment.

### 5.5 Setup

- **P1.** `asm session templates` prints the ready-made session types. `asm session list` names those that the project does not have, on stderr.
- **P2.** `asm session add <name>...` copies ready-made session types and their guardrails into the project. `asm session new <name>` does this first when the project does not have the type. Without a name, each command shows a list. When the project has the type, both commands use the files of the project.
- **P3.** The guardrail `tests` gets the test command that the tool finds, after a question. `--test-command` gives a different command. Without a command, the tool writes no file.
- **P4.** `asm worker new <name>` creates a worker file with placeholders. `--interactive` asks questions and writes the answers.
- **P5.** `asm squad new <name> <developer type>...` creates the squad file, the session types, the guardrails, `config.yml` and the members of the board. It stops when the squad file exists. `--board` writes the key `board` in the squad file. A developer can have flavors: `developer+python` makes the agent `python-developer`. The senior developer gets the flavors of the developers that its session type also has.
- **P6.** No setup command replaces a file.

### 5.6 Squads

- **Q1.** `asm squad up <name>` adds the agents and the roles of the file to the board. It changes no person and no role that the board has, except that a person gets the role of the file.
- **Q2.** The command starts one worker for each agent in the background, each in the worktree with the name of the agent. With names of agents, it starts only these agents. It does not start an agent that runs already. In a terminal, it then opens the cockpit.
- **Q3.** A ticket or a review with a role as its assignee goes to a free agent with this role. A ticket with an agent as its assignee goes only to that agent.
- **Q4.** The command checks the full file first: the keys, the session types, the flavors, the helpers, and names that the board cannot distinguish. An error starts no agent and changes no board.
- **Q5.** `asm squad down <name>` stops all agents. Each one saves its changes and returns its ticket. Without a terminal, `asm squad up` waits for the agents, Ctrl+C does the same as `asm squad down`, and the exit code is 1 when an agent fails. An agent that fails does not stop the others.
- **Q6.** `asm run <squad>/<agent>` runs one agent in the present folder.
- **Q7.** A squad has one board. A session type that names a different board stops the command.
- **Q8.** `asm squad new` also adds the agent `troubleshooter` with the type `bug-fixer`, and the agent `product-manager` with the type `technical-product-manager`.
- **Q9.** The new squad file turns on one branch for each feature, for all agents. A ticket of the type `test` runs without the guardrail `tests` of the senior developer. A session type that uses `origin/main` in `setup` stops the command before the first change.

### 5.6.1 Cockpit

- **V1.** `asm cockpit [squad]` shows each worker of the project on this computer: the session type, the model, the ticket, the present action, the time and the cost. It shows the completed tickets, the upcoming tickets, and the cost of each squad for today and for all time.
- **V2.** The workers continue after the cockpit closes.
- **V3.** A message reaches the agent after its present command. With an interrupt, the present command stops first. The report of the ticket contains the message.
- **V4.** A person can open the live conversation. The rules of the session type apply there. The time limit and the reminders wait until the person leaves.
- **V5.** "Finish" completes the ticket and stops the worker. "Park" gets a handover note from the agent, and "kill" ends the agent and its commands in one second. Parked and killed work is in a branch, and the ticket waits for a person.
- **V6.** A resume returns the ticket to the queue with the message of the person. The next agent continues from the saved files and the note, and the ticket gets one commit.
- **V7.** When the process of a worker does not answer, the cockpit ends it and saves the work. A worker that crashed shows its ticket, and the next start or a resume saves its work.
- **V8.** A copy of an agent runs under a different name and takes tickets of the same role. The squad file does not change.

### 5.7 Model aliases

- **M1.** An alias of `.asm/models.yml` can replace a model in a session type, in the model of a sub-agent, in a route and in an overrides file. A change in `models.yml` applies to each session that starts after it.
- **M2.** An `effort` in the same file as the alias has priority over the effort of the alias. An alias in a route or in an overrides file replaces the effort of the session type too, if the alias has one.
- **M3.** An unknown alias stops the command before a session starts and before a board changes. The message names the file, the key and the available aliases.
- **M4.** A value in `models.yml` has the form `provider/model` or `provider/model#effort`. An alias has only letters, digits, "-" and "_", and it cannot name a different alias.

### 5.8 Conversations

- **C1.** At the end of a session, the tool writes each conversation to `.asm/conversations/index.yml`. An entry has the id, the title, a synopsis, the session type and the start time. The last conversation is first. Without a title from OpenCode, the title is the first line of the first request.
- **C2.** `.asm/conversations/<id>.yml` lists the documents that the agent and its sub-agents read and changed with the file tools.
- **C3.** A conversation that continues keeps one entry and its start time, and its documents add up. Sessions that end at the same time lose no entry. A session in a worktree writes to the index of the main checkout.
- **C4.** No guardrail and no worker deletes or restores the index.
- **C5.** Git ignores the index.
- **C6.** `synopsis_model` in `config.yml` selects the model of the synopsis, as a model or as an alias. The default is the model of the session. The model gets short texts and not the full conversation. An error of the synopsis or of the index does not change the result of the session.
- **C7.** An entry has the ids of its issues on the board. These are the ticket of the worker, and the issues that the agent names in `light-plan` calls or `lpm` commands. The issues that the agent creates are also in the entry. A text that is not the id of an issue on the board is not in the entry. Without a board, the entry has only the ticket of the worker.
- **C8.** The worker gives the ids of the conversations to the provider in `conversations`, with `complete` and with `fail`. The `lpm` provider writes them in its comment on the ticket.

### 5.9 Skills for agents

- **K1.** The folder `packages/asm` of the tool is an `apm` package. A session type and a project can install it.
- **K2.** The skill `asm-conversations` finds a conversation in the index. Its script prints the texts of the conversation and one line for each tool call. An id that the computer does not have gives exit code 1.
- **K3.** `asm apm install` installs the package in the project of the current folder. The targets are those of `apm.yml` and of `--target`, and the command adds the new ones to `apm.yml`. Without targets, it uses the harnesses that `apm` finds. If there is none, it stops with exit code 1. The ready-made session types run this command in `apm_commands`.
- **K4.** `apm.yml` records the path of the package in the installed `asm`: with `./` in the project, with `~/` below the home folder, and absolute in other cases. An `asm` in a temporary cache does not install its package.
- **K5.** An install replaces the package of an `asm` in a different folder. The tool first tries the install in an empty folder, so a failed trial does not change the project.
- **K6.** `asm apm uninstall` removes the skills and the entry in `apm.yml`. If there is no entry, it stops with exit code 1.
- **K7.** The package has the skills `asm-set-up-squad`, `asm-assign-tickets`, `asm-conditions`, `asm-review-feature` and `asm-help-developer` for a squad. The ready-made types `supervisor` and `senior-developer` get them with `asm apm install`.
- **K8.** The ready-made types `product-manager`, `technical-product-manager` and `supervisor` get the skill `asm-conditions`. The two product managers also get the planner package of `lpm`, but only in a project with a board and on a computer with `lpm`.

### 5.10 Records

- **R1.** Each session appends one JSON record to a log outside the project folder. The record contains the session type, the model, the duration, the cost, the tokens, the tools, the skills, the sub-agents and the guardrail results.
- **R2.** `asm stats` prints totals for each session type and model.

### 5.11 Work without `lpm`

- **N1.** On a computer without `lpm`, all commands that need no board work: `asm session`, `asm stats` and `asm run` with a different provider command. The `lpm` provider stops, and its message names the command that installs `lpm`.
- **N2.** On a computer without `lpm`, a project with a board can start a session. The index of the conversations then names only the ticket of the worker, and the tool prints a warning.
- **N3.** A squad in which each agent has a different provider needs no board and no `lpm`. The providers get the names of the squad file in `identity` and in `escalate.to`.

### 5.12 Workspace sessions in Claude Code

Status: in development. All requirements have code. H41 is a limit and needs no code. The test in the window of VS Code is not done.

#### Files

| Place | What `asm` writes |
| --- | --- |
| `~/.asm/claude/<checkout>/` | The agent package, the record of all changes, and the state of the guardrails. Only `asm` uses this folder. |
| `.claude/settings.local.json` | The hooks, the variables, the entry for the folder above, and the tool that H37 removes. The file is private to the person. |
| `.claude/rules/asm-session/` | The instructions of the session type and of its packages, as one file for each instruction. |
| `.git/info/exclude` | The folder `asm-session` and a settings file that `asm` created, so that git ignores them on this computer. |
| `~/.claude.json` | The trust for the folder of the workspace session, and its MCP servers. With `CLAUDE_CONFIG_DIR`, this file is in that folder. |

A session type can have these keys for Claude Code. OpenCode ignores them:

```yaml
claude:
  subagent_model: sonnet                # sets CLAUDE_CODE_SUBAGENT_MODEL
  background_model: claude-haiku-5-5    # sets ANTHROPIC_DEFAULT_HAIKU_MODEL
  guardrail_timeout: 60m                # the time limit of one guardrail. The default is 60m
```

#### Start, change and end

- **H1.** `asm claude session new <name>` makes a session type the workspace session of the current checkout. The name can have flavors, as in S17. `--guardrails-enable` and `--guardrails-disable` work as in S9. When the project does not have the type, P2 applies.
- **H2.** The command does not start Claude Code. At the end, it prints what it installed, and tells the person to start a new conversation.
- **H3.** A checkout has a maximum of one workspace session. When one is active, `new` replaces it. The same name installs it again, with the present files of the session type.
- **H4.** `new` prepares the full agent package and runs the `setup` commands before it changes the active workspace session. A failure before that point leaves the earlier one active.
- **H5.** `asm claude session end` removes all that `asm` installed. Without an active workspace session, it says so and changes nothing.
- **H6.** `asm claude session status` prints the session type, the flavors, the guardrails for each hook and the variables. It also reports a change that did not finish, and a missing trust.
- **H7.** A person can change or end the workspace session while a conversation is open. The command then says that an open conversation keeps its earlier instructions and variables until it starts again.
- **H8.** `new` stops before the first change when a requirement is missing. It prints all missing requirements in one message, each with its correction. The requirements are:
  - a git repository
  - a `settings.local.json` that git never tracked
  - Claude Code 2.1.349 or later
  - `apm` in the `PATH`, when the session type has packages or MCP servers
  - the packages of the guardrails, after the question in G9
- **H9.** Without the command `claude`, `asm` cannot read the version of Claude Code. It then prints a warning and continues.

#### Files of the person

- **H10.** `asm` changes no file that git tracks. `git status` shows no difference after `new` and after `end`. The exceptions are the ready-made files of P2, the packages of G9 and files that `setup` commands write.
- **H11.** The record has each entry that `asm` adds, and the value that the entry had before. `end` removes only these entries and puts the earlier values back.
- **H12.** When the person changed an entry of `asm` in the settings, `end` keeps the value of the person and names it.
- **H13.** When the person changed a file in `asm-session` or a file of the agent package, `end` and `new` keep a copy and print its path.
- **H14.** `new` stops before the first change when `settings.local.json` is not valid JSON, or when the project has its own folder `asm-session`.
- **H15.** `asm` writes each change in the record before it makes the change. After a crash, the next `new` or `end` first removes the incomplete workspace session. Two of these commands do not run at the same time on one computer, because the worktrees of a repository share files. The second one prints a message and waits.
- **H16.** `asm` writes `~/.claude.json` only while it holds the lock of Claude Code, and it replaces the file in one step. All other values stay the same.

#### Skills, instructions and MCP servers

- **H17.** `apm` installs the skills and the sub-agents in the folder of the workspace session, with the target `claude`. `apm_commands` run there as in S19.
- **H18.** `asm` records in `~/.claude.json` that the person trusts this folder. It records no other folder. The person does no step for this. `end` removes the entry.
- **H19.** A skill of the project stays available when the session has a skill with the same name. The skill of the session then has a prefix.
- **H20.** The folder `asm-session` has the instructions of the packages, of the session type and of its flavors, and the text for `autonomy`. An instruction for some files, such as `**/*.py`, applies only to these files. `CLAUDE.md` does not change.
- **H21.** `asm` writes the MCP servers in `~/.claude.json`, private to the person and the project. The command `claude` is not necessary. When the person has a private server with the same name, that server stays, and `asm` prints a warning. A server of the session has priority over a server in `.mcp.json`.
- **H22.** Claude Code shares these servers between all worktrees of a repository. `asm` removes a server only when no workspace session of the repository uses it. When a session in a different worktree has a different server with the same name, that server stays, and `asm` prints a warning.

#### Guardrails

- **H23.** The hooks of Claude Code start the installed `asm`. The project gets no copy of a guardrail. The commands have absolute paths, so VS Code needs no `asm` in its `PATH`.
- **H24.** The active guardrails are those of the session type, of its flavors and of `--guardrails-enable`. These can be built-in guardrails and guardrails of the project in `.asm/guardrails`. `new` names the guardrails of the project that are not active.
- **H25.** `asm` runs a `guardrail.ts` of the project in its own Node process, from its original file. The same file works in OpenCode and in Claude Code without a change. It gets the same event, tool names and options.
- **H26.** A change in `guardrail.ts` applies at the next hook. A change in `guardrail.yml` or in the session type applies after `new`.

| Hook of a guardrail | Event in Claude Code |
| --- | --- |
| `start` | The start of a new conversation, before the first message of the person gets to the agent |
| `before-tool` | `PreToolUse` |
| `after-tool` | `PostToolUse` and `PostToolUseFailure` |
| `stop` | `Stop`, after each answer of the main agent |

- **H27.** The `stop` guardrails run after each answer, also when the agent changed no file. `asm` does not skip a guardrail without a message. To run fewer tests, use a progressive guardrail such as `python-tests`, `--guardrails-disable`, or a different session type.
- **H28.** The order, `priority`, `only_tools` and `max_blocks` work as in 5.2. After `max_blocks` consecutive blocks, the agent stops, and the person reads which guardrail fails. A new message of the person starts the count again. The limit of Claude Code for consecutive blocks does not stop the agent earlier.
- **H29.** Each conversation has its own records of the guardrails. A conversation that continues keeps them. An open conversation without records runs the `start` guardrails at its next message or tool call.
- **H30.** A `start` guardrail that blocks refuses each message of the person and gives the reason, until it passes.
- **H31.** A guardrail that throws an error blocks. A guardrail that gives no result in the time of `claude.guardrail_timeout` blocks too. The format is that of `ticket_timeout` in a worker file. When `asm` itself cannot start, Claude Code blocks each tool call and each message, and shows the error. It cannot block the end of an answer in that case.
- **H32.** The tool guardrails also check the calls of sub-agents. A sub-agent that ends does not run the `stop` guardrails.
- **H33.** In a worktree with its own workspace session, only its own guardrails run. This also applies when the agent enters the worktree during a conversation. In a worktree without one, the guardrails of the main checkout run, and they check the files of the worktree.
- **H34.** `protected-files` also restores a file that the person changes during a conversation, as in OpenCode.

#### Permissions and other keys

- **H35.** The last rule in `permissions` that matches a tool call decides. `deny` refuses the call, and `ask` asks the person. `allow` approves nothing: the permission mode of Claude Code then decides. `asm` checks each part of a shell command, and the strictest effect applies. The refusal of a guardrail has priority over a question.
- **H36.** The agent cannot start or end a workspace session with `asm`. It cannot edit `settings.local.json`, the folder `asm-session`, the folder of the workspace session, or the files of an active guardrail or session type. It can write a new guardrail. This prevents accidents. It is not a sandbox, because a shell command can go around it.
- **H37.** With `autonomy: auto`, the agent has no tool `AskUserQuestion`.
- **H38.** `board` sets `LPM_BOARD_PATH`, as in S20 and S21.
- **H39.** `claude.subagent_model` and `claude.background_model` accept the model names of Claude Code. Aliases of `models.yml` do not apply. A name with the provider `anthropic/` is an error, and `background_model` needs the full name of a model. A flavor cannot have the key `claude`.
- **H40.** `new` prints one line for each key that has no effect in Claude Code: `model`, `effort`, `project_assets`, `permission_mode`, `opencode` and the plugins of S15.
- **H41.** The index of the conversations and `asm stats` do not include conversations in Claude Code.
- **H42.** The ready-made guardrails for tickets do nothing in a workspace session, because it has no ticket. See W23.
- **H43.** A person can delete a worktree without `end`. The next `new` or `end` in the repository removes all that the session of the worktree left, and names the worktree. It keeps a copy of a changed file, as in H13.

### 5.13 Board for squads

- **B1.** The board template makes a valid `lpm` board with the levels epic, feature and ticket, and with ten types of ticket.
- **B2.** Its named conditions check the tests, the changed files, the architecture and the documents of the product. `tests-fail` refuses a test command that did not run. Without `cdec` or `pmt`, the condition names the program to install.
- **B3.** An agent of a worker cannot close a ticket with the condition `human`. A person can.
- **B4.** After the approval of a feature, its conditions run on its branch. The branch then goes into the local `main`, in the main checkout, and the feature closes. A feature without a branch closes without a merge.
- **B5.** A conflict or a correction ticket does not change `main`. The same applies to a main checkout on a different branch, and to a change of a person in the same file. The feature stays open, and the reviewer gets the reason.
- **B6.** An agent with a commit in the feature cannot approve it. A merge of `main` is not such a commit.
- **B7.** A change of an approval path needs a closed ticket of a person before the merge. A later change needs a new one.
- **B8.** `asm lpm init` asks for the test command, the folders and the approval paths, and writes them in the board and in the guardrails.
- **B9.** The board has the registry templates "Feature", "Feature without a design" and "Bug". Each ticket waits for the one before it. The command of an action runs in the worktree of the agent.
- **B10.** `asm lpm init` changes nothing in a project with a board, and nothing without the approval of the commands.
- **B11.** `asm lpm review <ticket>` shows the last commit of the feature in the worktree `review`, also while an agent uses the branch. Changes in this worktree stop the command.
- **B12.** A squad on this board completes a feature from its requirements to the merge. A person only approves the requirements and reviews the epic. This includes a refused design, a correction and a later bug.

## 6. Security

- `asm claude session new` records the trust for the folder that it creates. Read a session type from the internet before you use it, because Claude Code then loads its skills without a question.
- A session type runs commands from its files. Treat a session type from the internet as code. Read it before you use it.
- The default `permission_mode` is `allow_all`, also for a worker with no person present. The included session types deny `git push`. A deny rule and a permission mode are not a sandbox. The approval model of `auto` can make a mistake.
- Hidden assets are not secret. The agent can still read a file in the project folder.

## 7. Out of scope

- A marketplace or registry for session types and guardrails.
- Squads, workers and `--prompt` in Claude Code.
- An adapter for harnesses other than OpenCode and Claude Code.
- Publication to npm. Node does not run TypeScript files from `node_modules`, so a published package needs a build step.
- Ready-made providers other than `lpm`. The contract in 5.3 permits them, and a project can add its own.

## 8. Risks

| Risk | Control |
| --- | --- |
| The `stop` guardrail uses the OpenCode hook `experimental.idle`, which can change. | The OpenCode version is pinned. An end-to-end test covers the hook. |
| OpenCode selected a hosted model when the configured model was not usable (observed with version 2.6.7). | S8. A test checks that the session fails. |
| `apm install` does not install instructions for OpenCode. | The tool runs `apm compile` and adds the result to the OpenCode configuration. |
| OpenCode ignores an agent file with a Claude Code `tools` list, and shows no warning (observed with version 2.6.7). | The tool converts the list to permissions. A tool with no equivalent stays denied, and the tool prints a warning. |
| A new version of Claude Code can change the state file, the hooks or the load of skills from a listed folder. | H8 checks the lowest version. A test with the real Claude Code covers the load of the skills, the trust and the hooks. |
| `asm` or Node moves while a workspace session is active. All hooks then fail, and H31 blocks the agent. | The message names the missing program. `asm claude session new` writes the paths again. |
