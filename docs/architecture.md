# Architecture and code walkthrough

This document explains how `asm` works and why. Read it to review the design or to change the code. For the behaviour of each feature, read the [feature map](features/index.md). For the requirements, read the [specification](specification.md).

## 1. The idea

An agent harness such as OpenCode reads its skills, sub-agents and rules from the project folder and from the home folder. All sessions of a project then get the same set.

`asm` turns this around. It builds a **temporary folder for each session** with only the selected assets, and tells OpenCode to read its configuration from that folder. The agent still works in the project folder. Thus two sessions can use one project with different models, skills and rules, and the project files do not change.

Three parts use this base:

- **Guardrails** decide if the agent can finish.
- A **worker** runs one session for each ticket.
- A **provider** connects the worker to a ticket board.

## 2. The parts

The code in `src` has four layers. Each layer is a folder. A file uses its own layer and the lower layers, and never a higher one:

```text
 entry            cli.ts                      plugin.ts  <-- OpenCode loads it
                    |                             |
                    v                             v
 application      worker.ts --> session.ts    guardrail-engine.ts      project-setup.ts
                    |               |             |
                    v               v             v
 infrastructure   tickets/       opencode/    guardrails/        settings.ts, records.ts, conversation-index.ts
                    |
                    '--JSON--> provider command, for example "asm provider lpm" --> board
 domain           the types that all layers share: events, results, sessions, tickets
```

| Layer | Responsibility | Does not know |
| --- | --- | --- |
| `src/entry/` | The two places where a call comes in: `cli.ts` from a person, and `plugin.ts` from OpenCode | How a session or a check works |
| `src/application/` | What the tool does: `session.ts`, `model-access.ts`, `agent-package.ts`, `worker.ts`, `squad-runner.ts`, `guardrail-engine.ts`, `guardrail-packages.ts`, `worktree.ts`, `project-setup.ts` | Who calls it |
| `src/infrastructure/` | The contact with files, git and other programs | Why the tool needs the data |
| `src/domain/` | Shared types. It reads no file and starts no program | All other layers |

`src/infrastructure/` has four folders. Each one hides one subject from the other code:

| Folder | Responsibility | Does not know |
| --- | --- | --- |
| `guardrails/` | The built-in guardrails, and the files `guardrail.yml` | OpenCode |
| `packages/` | pip, npm and `pyproject.toml`: finds, installs and deletes packages | Which guardrail needs a package |
| `opencode/` | The program, the model accounts, the database, the agent files, the activity and the conversations of OpenCode | What a guardrail checks |
| `tickets/` | The worker file, the squad file, the board and its members, the provider command and the `lpm` provider | Sessions |

The guardrails contain no OpenCode type, so a different harness can use them. The worker contains no `lpm` type, so a different board needs only a new command.

Two checks keep the layers. `cdec check` compares the types with the rules in `.cdec/main/rules.yaml`. `test/layers.test.ts` reads the imports, because `cdec` does not see a call in a function.

After you move or rename a folder of `src`, update the baseline with `cdec check -A reference`. With an old baseline, `cdec check` can miss a wrong dependency and report no error.

The code is TypeScript that Node runs directly, without a build step.

## 3. One session, step by step

`asm session new developer --prompt "..."` checks the settings, the accounts and the packages, and calls `runSession` in `src/application/session.ts`. Everything happens in this order:

| Step | Function | Result |
| --- | --- | --- |
| 1 | `loadSessionType`, `GuardrailCatalog.load` | Checked settings. An invalid file stops here, before any change |
| 2 | `AgentPackage.prepare`, `ModelAccess.prepare` | If the session type has packages, the program `apm` is available. A missing `apm` starts a question. Each account that the models need is connected. A missing account starts a login, which repeats until it succeeds or the person stops. Without a terminal, it stops here |
| 3 | `GuardrailPackages.prepare` | Each package that the guardrails need is installed. A missing package starts a question, or stops here |
| 4 | `createConfigFolder` | The temporary folder `asm-session-<name>-XXXX` |
| 5 | `AgentPackage.install` | `apm_commands` and `apm` install the assets into it |
| 6 | `convertAgentFiles` | Agent files in the OpenCode format |
| 7 | `openCodeConfig` | `.opencode/opencode.json`: model, rules, skills, MCP servers |
| 8 | `runSetupCommand` | The `setup` commands run in the project folder |
| 9 | `startGuardrails` | Each guardrail records the first state |
| 10 | `writePlugins` | A file of two lines that loads our plugin, and one line for each plugin of the session type |
| 11 | `OpenCode.prepareDatabase` | The OpenCode database exists (only the first time) |
| 12 | `OpenCode.run` or `OpenCode.serve` | The agent works. A ticket uses a [private server](#the-private-server-of-a-ticket) |
| 13 | `readOutcome`, `TicketDeclaration.read`, `readActivity`, `saveRecord`, `ConversationIndex.save` | Result, report, one line in the log and one entry in the conversation index |
| 14 | `finally` | The tool deletes the temporary folder |

The temporary folder looks like this. Use `--keep` to see a real one:

```text
asm-session-developer-a1b2c3/
├─ apm.yml, apm.lock.yaml       input and output of apm
├─ AGENTS.md                    instructions from the packages
├─ session-instructions.md      the text of "instructions" in the session type
├─ session-control.md           the rules about questions and plans, from "autonomy" and "permission_mode"
├─ declaration.json             the declared result of a ticket (written by the plugin, only in a worker)
├─ activity.json                usage, tools, last message (written by the plugin)
├─ conversations.json           titles, synopses and documents (written by the plugin)
├─ .opencode/                   the only configuration folder that OpenCode reads
│  ├─ opencode.json
│  ├─ skills/  agents/
│  └─ plugins/                 agentic-session-manager.ts, and session-<name>.ts for each plugin of the session type
└─ guardrails/
   ├─ settings.json             which guardrails, with which options
   ├─ outcome.json              results (read after OpenCode ends)
   └─ files/<name>/             first state, for example copies of protected files
```

### How `apm` installs the assets

[`apm`](https://github.com/microsoft/apm) is a package manager for agent assets. The key `apm` in `<name>.session.yml` has the same syntax as the `dependencies` of an `apm.yml` file. `AgentPackage` in `src/application/agent-package.ts` writes an `apm.yml` with these entries into the temporary folder and runs two commands there:

```text
apm install --target opencode     skills, sub-agents and MCP servers
apm compile --target opencode     instructions, as one AGENTS.md
```

Then the tool corrects four differences between `apm` and OpenCode:

| `apm` writes | OpenCode needs | Correction |
| --- | --- | --- |
| Skills in `.agents/skills` | Skills in its configuration folder | `createConfigFolder` moves them |
| Agent files with the Claude Code key `tools: Read, Bash` | Permission rules. It ignores a file with that list, without a warning | `toOpenCodeAgent` converts the list. A tool with no equivalent stays denied |
| MCP servers in the format of OpenCode V1 | The format of V2 | `installedMcpServers` |
| `AGENTS.md` in the temporary folder | A path in `instructions` | `openCodeConfig`. The text of `instructions` in `<name>.session.yml` gets a file and a path too |

`loadSessionType` accepts a name with flavors, for example `developer+python`. `SessionReference` in `src/domain/session-reference.ts` reads this text, and `addFlavors` adds the settings of each flavor to the base settings. The rest of the code gets one complete `SessionType`. Only the records use the text again, so `asm stats` has a row for each combination.

The commands in `apm_commands` run between the write of `apm.yml` and `apm install`. For example, `cdec apm install` adds the package of `cdec` to this file. `asm apm install` is `SkillPackage.install`: it does the same for the folder `packages/asm`, in a session and in a project. `SkillPackage` and `AgentPackage` run `apm` through the class `Apm`.

A relative path such as `./package` starts from the folder of the session type. `AgentPackage` changes it, because `apm` runs in a different folder.

### How the other assets stay hidden

`OpenCode.run` and `OpenCode.serve` set variables that point OpenCode to our folder and stop the project configuration: `OPENCODE_CONFIG_DIR`, `OPENCODE_DISABLE_PROJECT_CONFIG` and `OPENCODE_DISABLE_CLAUDE_CODE`. These do not hide the skills in `~/.agents/skills`, so `openCodeConfig` also adds a policy that permits only the installed skills.

`project_assets` selects the level: `none`, `instructions` (the default, adds only `AGENTS.md` or `CLAUDE.md` of the project) or `all`.

### Why each rule exists two times

OpenCode has *permissions*, which an agent file can override, and *policies*, which nothing can override. `openCodeConfig` writes each rule of `<name>.session.yml` as both (`toPolicy`). Without the policy, a sub-agent from a package could permit what the session denies.

A policy also permits only the providers of the models in `<name>.session.yml` (`modelProviders`). During development, OpenCode used a hosted model when the configured model was not available. With the policy, the session fails, and the code does not go to a different provider.

### How a permission mode decides

`PermissionGate` runs in the plugin and answers the hook `permission.evaluate` of OpenCode. OpenCode calls this hook before each tool call that no `deny` rule refuses, also for a sub-agent and for an MCP tool.

1. Before the first tool call, `askGate` changes each `allow` in the rules of all agents to `ask`. The hook then gets `allow` only for a call that a person always allows.
2. `ModeRules.decide` compares the call with the rules of the session type. When no rule matches, the table of the mode decides.
3. In the mode `auto`, the decision can be "judge". `ApprovalJudge` then asks the model of `approval_model`. The plugin gives it the requests of the person and the input of the tool.
4. `PermissionGate.evaluate` returns the decision. When nobody is present, "ask" becomes a refusal with a reason.

The mode is a field of `PermissionGate`, so `/mode` can change it during the session. Rules in `opencode.json` cannot change during a session. See [Permission modes](features/permission-modes.md).

### The private server of a ticket

For a ticket, `OpenCode.serve` starts `opencode serve` with the environment of the session folder. The server listens only on `127.0.0.1`, and a request without its random password gets the status 401. `AgentConversation` creates the conversation, sends the prompt and waits until the agent has no more work. Another process of `asm` can thus send the agent a message, or show the conversation to a person.

- The server stays active during the hook `idle`, so the reminders and the `stop` guardrails finish before the session ends.
- `--stdio` ends the server when the worker process ends, also after a crash.
- Only the classes `OpenCode` and `AgentConversation` start or contact OpenCode. Otherwise nobody can guarantee the skills, the guardrails and the plugins of the session type. `test/open-code.test.ts` checks this.

## 4. Guardrails

A guardrail of a user is one function (`Guardrail` in `src/domain/guardrail.ts`):

```ts
type Guardrail = (event: GuardrailEvent, context: GuardrailContext) => GuardrailAnswer
```

It gets an event and returns `{ verdict: 'allow' }`, or `{ verdict: 'block', reason }`, directly or as a promise. The agent reads the reason.

Each event is a class with the parent `GuardrailEvent`. Its method `starts` tells the engine which guardrails to run. `ToolEvent` also looks at the key `only_tools`.

The table shows the moments in OpenCode. [Guardrails in Claude Code](features/claude-code/guardrails.md) has those of Claude Code, where each hook is a new process.

| Event | When | Effect of a block |
| --- | --- | --- |
| `start` | Before OpenCode starts | The session does not start |
| `before-tool` | Before a tool call | The call does not happen |
| `after-tool` | After a tool call | The agent sees the reason in the result |
| `stop` | The agent wants to finish | The agent gets the reason and continues |

**From YAML to function.** `GuardrailCatalog` in `src/infrastructure/guardrails/guardrail-catalog.ts` reads `guardrail.yml`, adds the options of the session type and checks them. The engine knows each entry by its name, so one check can run more than one time. `use` is the name of a built-in guardrail or the path of a TypeScript file. The engine finds a built-in guardrail in the map `BUILT_IN` in `registry.ts`, or imports the file.

**Built-in guardrails.** Each one is a class with the parent `BuiltInGuardrail`. The class has the options, the hooks, the packages and the check, so one file shows all of them.

**Packages.** `GuardrailPackages` in `src/application/guardrail-packages.ts` collects the packages of the guardrails and asks the person. A `PackageManager` does the work: `PythonPackages` for pip and `NpmPackages` for npm. `PyprojectFile` changes one line in `pyproject.toml` and compares all other values before it writes the file. The [packages](features/guardrails/packages.md) document has the behaviour.

**Two processes.** The guardrails start in our process and continue inside the OpenCode process, because the plugin runs there. The two processes share the files in `guardrails/`:

1. `GuardrailEngine.start` writes `settings.json` and runs the event `start`.
2. The plugin calls `GuardrailEngine.load`, which reads the settings and the saved state.
3. After OpenCode ends, `readOutcome` reads the results.

### How the plugin connects to OpenCode

`createPlugin` in `src/entry/plugin.ts` uses three hooks:

```ts
await session.hook('experimental.idle', ...)   // stop
await tool.hook('execute.before', ...)         // before-tool: an error prevents the call
await tool.hook('execute.after', ...)          // after-tool: adds the reason to the result
```

The first hook is the important one. OpenCode calls it when the agent has nothing more to do:

```ts
const decision = await engine.stop(sessionID)
if (isBlocked(decision)) await session.synthetic({ sessionID, text: decision.reason })
```

`session.synthetic` adds a message, and the agent starts to work again. This loop is the full mechanism behind "the agent cannot finish until the tests pass".

The hook runs only for the main agent. A sub-agent has a `parentID`, and the main agent is responsible for its work.

### How the loop ends

`GuardrailEngine.stop` counts consecutive blocks for each guardrail. After `max_blocks`, it asks the agent for a short report and then permits the end. The session has failed, and the exit code is 1.

Four rules make this safe:

- An error in a guardrail blocks (`#check`). It does not allow by accident.
- `protected-files` runs first, so the other guardrails check the restored files. `inRunningOrder` in `src/domain/guardrail.ts` sorts the others by `priority`.
- A guardrail does not run after the failure of one with a lower `priority` (`#mustWait`). It keeps its number of blocks. If not, an agent that breaks one check while it corrects the other would never reach `max_blocks`.
- An unattended session fails if the `stop` guardrails did not run (`guardrailFailures`). The hook is experimental, and a new OpenCode version might not have it.

### The built-in guardrails

| Name | How it works |
| --- | --- |
| `command` | Runs `fix` (optional), then `run`. An exit code that is not 0 blocks |
| `protected-files` | Copies the files at the start and restores each difference |
| `coverage-floor` | Compares the last percentage in the output with the value at the start |
| `python-tests` | `pytest-testmon` selects the tests |
| `csharp-tests` | Finds the changed files, then their projects, then the test projects that use them |
| `cdec` | Runs `cdec check`, and compares the duplicate pairs with those at the start |

For C#, `CSharpTests` writes all files to a git tree with a separate index. The difference between two trees gives the changed files, also when nobody made a commit. The index of the user does not change.

## 5. The worker

`Worker` in `src/application/worker.ts` is a loop:

```text
ask the provider for a ticket (next)
  none      -> wait, or exit after idle_timeout
  a ticket  -> run one new session with the text of the ticket
                 declared, guardrails allow -> git commit -> provider "complete"
                 failed                     -> save in a branch -> clean folder -> provider "fail"
```

`findFailure` makes the decision from the session result. It returns nothing, `Escalate`, `WaitForPerson` or `Retry`:

| Result of the session | The worker |
| --- | --- |
| `complete_ticket`, and all guardrails allow | Commits and completes the ticket |
| Failed guardrail, timeout, `ask_for_help`, or no declared result | Escalates the ticket and continues with the next one |
| `ask_for_help` with `autonomy: auto` | Gives the ticket the flag `help` for a person, and continues with the next one |
| OpenCode error, for example no connection to the model | Returns the ticket and stops. The next ticket would have the same problem |
| Ctrl+C | Returns the ticket and stops |
| More turns than `max_turns` | Starts no session. The ticket waits for a person |
| The sessions of this run cost `max_cost` or more | Stops after the current ticket |

**Git.** `Repository` in `src/infrastructure/repository.ts` never uses `git reset --hard` or `git clean`. To get a clean folder, it commits everything to `agent/<ticket>-attempt-<n>` and goes back to the start. If this fails, the worker stops and leaves the folder as it is.

**The agent does not control its own checks.** `prepareSessions` adds two rules to each session: no `git commit` or `git push`, and all files in `.asm/` are protected. A rule of the session type that names `git push` comes after them, so it has priority. The worker also reads all settings one time at the start.

### The provider contract

A provider is a command. The worker adds the operation as the last argument, writes one JSON object to its input, and reads one JSON object from its output:

| Operation | Input (in addition to `identity` and `options`) | Output |
| --- | --- | --- |
| `next` | - | `{"ticket": {id, title, prompt, metadata, turns, branch}}` or `{"ticket": null}` |
| `complete` | `ticket`, `report`, `conversations`, `commit` | `{}` |
| `fail` | `ticket`, `message`, `report`, `conversations`, `branch`, `action`, `escalate`, `reason`, `to_role` | `{}` |
| `list` (optional) | - | `{"tickets": [{id, title, assignee, state, blocked_by}]}` |
| `release` (optional) | `ticket`, `message` | `{}` |

`Provider` in `src/infrastructure/tickets/provider.ts` checks the output. The contract is a command and not a TypeScript interface, so a provider can use any language. `conversations` is a list with the OpenCode ids of the conversations about the ticket. It is empty when no session started. `turns` is only necessary for a worker with `max_turns`. `branch` is optional: `{name, base}` names the git branch for the commits of the ticket, and the branch from which a new one starts. A small script can also extend an existing provider. The worker stops a call after 10 minutes.

Only the cockpit calls `list` and `release`. `list` returns the tickets that no agent started, in the order in which the agents will probably take them. `state` is `ready`, `blocked`, `unreleased` or `waits_for_person`. `release` returns a ticket that waits for a person to the queue. In `fail`, the `reason` `paused` means that a person stopped the work, and `to_role` means that the agent is a temporary copy.

### The `lpm` provider

`lpm` is optional. It is not a package of this project, and only the code that uses a board starts it. A computer without it can run sessions, and workers with a different provider command.

`Lpm` in `src/infrastructure/tickets/lpm-program.ts` is the only class that starts the program. It reads the board with the tools of `lpm mcp`, because they give JSON. It changes a ticket with the normal commands, because these commands wait until the conditions of the ticket end. When the program is missing, the error names the command that installs it.

`src/infrastructure/tickets/lpm.ts` uses this class:

- `next` approves the commands of the conditions, then takes the first ticket of the queue with `lpm task start`, which is atomic. If a second worker with the same identity was faster, it takes the next ticket.
- The prompt is the text of `lpm instructions <id>`. It contains the parents of the ticket and all comments, so a senior agent sees what the junior agent tried.
- A finished feature or epic comes as a review, and only to its assignee. When the assignee is a role, it goes to an agent that covers the role. When the reviewer adds a ticket, `lpm` opens the feature again, and `isReopened` stops the provider from closing it. The guardrail `review-done` merges the branch of an approved feature. See [Squad board](features/squad-board.md#merge-of-a-feature).
- `turns` is the number of `claimed` entries in the activity of the ticket, after the last entry `flag cleared`. `lpm` writes both entries, so the tool stores no count.
- The provider sets `LPM_AUTO_ACTIONS=0`. `lpm` would fire the automatic actions of a ticket when the provider takes it, and nobody would read their prompts.
- With the option `feature_branches`, `FeatureBranches` in `src/infrastructure/tickets/feature-branches.ts` finds the feature of the ticket and returns its branch. No other class knows this rule, and the worker sees only a name and a base.
- An escalation to an agent changes the assignee and does not set a flag, because `lpm` offers no flagged ticket. An escalation to a person sets the flag `help`. A parked or killed ticket gets the flag `paused`.
- `list` takes the order from the table of `lpm queue simulate`, because this command has no JSON output. All other facts come from the JSON tools.

### How a person controls a worker

The worker and the cockpit are two processes. They share only the folder of the run in the state folder of `asm`, so a worker continues when the cockpit closes or crashes.

| File | Writer | Content |
| --- | --- | --- |
| `run.json` | Worker | The phase, the ticket, the last tool calls, the changed files, the cost and the exit code |
| `commands.jsonl` | Cockpit | One line for each message or stop request |
| `connection.json` | Worker | The address and the password of the OpenCode server, while the agent works. Only the user can read it |
| `life.lock` | Worker | The system releases it when the process ends. A released lock without an exit code is a crash |
| `view.lock` | Cockpit | Taken while a person is in the live conversation |
| `log.txt` | Worker | The lines that the worker prints |

- `WorkerControl` in `src/application/worker-control.ts` writes the state one time each second, and does the commands.
- `Cockpit` in `src/application/cockpit.ts` reads the runs and makes an `Overview`. `CockpitScreen` in `src/entry/cockpit-screen.ts` draws it and reads the keys.
- `TicketHistory` in `src/infrastructure/ticket-history.ts` adds one line for each attempt to `attempts.jsonl`. The totals, "NEEDS YOU" and the saved work of a ticket come from this file.
- `ProcessTree` in `src/infrastructure/process-tree.ts` kills OpenCode and all commands that it started.
- `RunRecovery` in `src/application/run-recovery.ts` does the last steps of a dead worker: it saves the files, writes the attempt and tells the provider. It records each step, so a second call continues after an error.

## 6. Worktrees and records

`createWorktree` in `src/application/worktree.ts` runs `git worktree add`, then links, copies and runs commands. `findFolders` in `src/entry/cli.ts` separates three folders that are the same without a worktree:

| Folder | Content |
| --- | --- |
| Settings folder | Session types, guardrails and tools |
| Workspace | The files that the agent changes |
| Board folder | The main worktree. The provider runs here |

`ActivityLog` in `src/infrastructure/opencode/activity.ts` collects usage and tool calls in the plugin. After the session, `saveRecord` adds one line to `sessions.jsonl` outside the project. `asm stats` reads this file.

### The conversation index

OpenCode keeps the text of each conversation in its own database, and the index keeps only the id and a description. The work has two parts, because the plugin runs in the OpenCode process:

1. `ConversationLog` in `src/infrastructure/opencode/conversation-log.ts` collects the title, the synopsis, the documents and the possible issue ids of each conversation. The plugin saves them in `conversations.json` in the session folder.
2. After OpenCode ends, `BoardIssues` in `src/infrastructure/tickets/board-issues.ts` asks `lpm` which ids are real issues, and keeps only those. Then `ConversationIndex` in `src/infrastructure/conversation-index.ts` merges them into `.asm/conversations/`. `FileLock` permits one writer at a time.

`SynopsisWriter` asks the model through `TextModel`, which calls `experimental.generate.text`. `ApprovalJudge` uses the same class. This request has no conversation, so `synopsis_model` can have a different provider than the session. OpenCode returns no cost for it.

The folder `packages/asm` contains the skill that reads the index. `apm` installs it from there, so the skill has the version of the tool.

The index is in the main checkout, because a worktree can be deleted. `asm` excludes the folder from `protected-files`, because other sessions write to it while a worker runs.

### The board of an agent

`BoardLocation` in `src/infrastructure/tickets/board-location.ts` finds the board in this order:

1. The key `board` of the worker file or the squad file, then of the session type
2. The variable `LPM_BOARD_PATH`
3. The board of the main worktree

It looks only for the file `.lpm/config.yml`, so it does not need `lpm`. `share` then sets `LPM_BOARD_PATH`. All `lpm` commands and `lpm mcp` obey this variable, and each program that the tool starts inherits it. Thus an agent cannot write to a copy of the board in its worktree by accident.

## 7. Setup of a project

`ProjectSetup` in `src/application/project-setup.ts` adds files to a project. It has one method for each command:

| Method | Command | It adds |
| --- | --- | --- |
| `addSessionType` | `asm session add`, `asm session new` | The session type and its guardrails |
| `addWorker` | `asm worker new` | One worker file |
| `addSquad` | `asm squad new` | Session types, a squad file, `config.yml` and the members of the board |

It uses three classes. `Templates` copies the files of the folder `templates`, and never replaces a file. `TestCommandFinder` looks at the files of the project and finds the test command. `Roster` reads and adds the people and the roles of the board.

The folder `templates` has the layout of a project. Thus `listSessionTypes` and `loadSessionType` also read and check the templates. To add a ready-made session type, add a file `<name>.session.yml`. No code changes.

`ProjectSetup` asks for the test command through the interface `Interviewer`. `Terminal` in `src/entry/` implements it, so the application layer does not know the terminal.

## 8. Squads

A squad file defines several workers. Three classes do the work of `asm squad up`:

| Class | Work |
| --- | --- |
| `SquadFile` in `src/infrastructure/tickets/squad-file.ts` | Reads and checks the file. `worker` makes the `WorkerConfig` of one agent, with the ids of the board. When no agent uses the `lpm` provider, there is no `Roster`, and the ids are the names in the file |
| `Roster` in `src/infrastructure/tickets/roster.ts` | `join` adds the agent as a person and its role as a role, and connects them |
| `SquadRunner` in `src/application/squad-runner.ts` | Connects the accounts of all agents, installs the packages of their guardrails, and creates the worktrees one after the other. Then it starts the process `asm run <squad>/<agent>` for each agent in the background, with a log file. `wait` prints the logs when there is no terminal, and `stop` ends the processes |

The worker does not know about squads. Each agent is an independent process: one that fails does not stop the others. This is also necessary, because `Worker` uses commands that block, such as `apm install`. `startWorker` in `src/entry/cli.ts` sets `LPM_USER`, so an agent that calls `lpm` acts with its own identity.

`Roster` compares full names. The search of `lpm` also accepts the start of a name, so the agent `ada` could get the tickets of a person "Adaline".

## 9. Decisions and their price

| Decision | Reason | Price |
| --- | --- | --- |
| A temporary folder for each session | Isolation, and no change in the project | `apm` runs at each start (a few seconds) |
| Start the OpenCode CLI, not its server API | Interactive and unattended sessions use the same path | Results return through files |
| Pinned OpenCode version | The stop hook is experimental | An update needs work. See [Limits](limitations.md) |
| The worker commits, not the agent | One commit for each ticket, only after the checks | The agent cannot structure its commits |
| The session type gives the right to push | A person decides which agent can publish, and to which branches | The instructions of that agent must contain the steps. No ready-made type can push |
| Tool calls are allowed when no person is present | A worker cannot wait for an answer | The rules are not a sandbox |
| The board goes to the agent as `LPM_BOARD_PATH` | `lpm` documents it, and it works for commands and MCP servers | A person who runs `lpm` in a worktree does not have the variable |
| `asm` starts the program `lpm`, and does not load it as a library | A person without a board does not install it. The agent, the guardrails and the provider use the same version | One call takes approximately 0.2 seconds |
| The Python packages of the guardrails are in `pyproject.toml` | Each colleague and each new environment gets them | The tool changes a file of the project, after your agreement |
| A role is a role of the board, not a setting of the worker | `lpm` already gives the tickets of a role to the persons that cover it | Two agents with one role can split a feature over two branches |
| A ready-made type is a copy in the project | You can change it, and a worker reads it from the branch | A new version of the tool does not update the copy |
| A model writes the synopsis after each finished answer | A person who stops a session later still has a synopsis | One more model request, and its cost is not in `asm stats` |
| No build step | Less to maintain | Not possible to publish to npm as it is |

## 10. Where to start a change

| You want to | Start here |
| --- | --- |
| Add a ready-made session type | A file in `templates/.asm/session_types/`. Add its name to `test/setup.test.ts` |
| Add a flavor to a ready-made type | `flavors` in its file in `templates/.asm/session_types/` |
| Add a key to `<name>.session.yml` | `sessionSettings` in `src/infrastructure/settings.ts`, then `openCodeConfig`. For a key that a flavor can also have: `sessionLayer`, then `SessionReference.addFlavors` |
| Accept an alias in a new place | Call `applyTo` of `ModelAliases` directly after the tool reads the file |
| Add a key to the squad file | `workerSettings` in `src/infrastructure/tickets/worker-file.ts` for a key that a worker file can also have. If not, the schema in `squad-file.ts` |
| Add a built-in guardrail | A class with the parent `BuiltInGuardrail` in `src/infrastructure/guardrails/`, and one line in `registry.ts`. The method `dependencies` names its packages. Give the check and its options a text with `.describe()`, and `npm run docs` adds them to the [guardrail index](guardrails.md) |
| Support the packages of a different language | A class with the parent `PackageManager` in `src/infrastructure/packages/`, and a key in `GuardrailDependencies` |
| Support a different board | A new provider command in a worker file or a squad file. The worker does not change |
| Support a different harness | A replacement for `src/entry/plugin.ts`, for `src/infrastructure/opencode/`, and for `openCodeConfig` |
| Update OpenCode | `package.json`, then `npm test`. The end-to-end tests start the real program |

**Tests.** `test/fake-model.ts` is a small server that acts as a model. `test/session-project.ts` creates a project that uses it. Thus the tests run the real OpenCode, `apm`, `git` and `lpm`, but no real model.
