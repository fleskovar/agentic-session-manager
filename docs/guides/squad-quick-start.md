# Quick start: sessions and squads

This guide starts one agent, and then a squad of agents that develops a project. The commands create the YAML files. You change a file only when you want a different behaviour. To learn one function at a time, use the [tutorials](tutorials.md).

> **Tested:** a full squad on a board of `asm lpm init`, with the real `git`, `lpm`, `cdec` and `pmt`. A scripted model did a feature with a refused design and a correction, and then a bug. The cockpit, in a pseudo terminal with a scripted model: each key of step 6.
>
> **Not tested:** real models in a squad, and Unity tests. Do the first run on a test repository, and look at it while it works.

## 1. Install the tools

You need Node 24 or later, `git`, and:

| Tool | Command | Necessary for |
| --- | --- | --- |
| `asm` | In the folder of this repository: `npm install`, then `npm link` | All |
| `apm` | See <https://github.com/microsoft/apm> | All |
| `claude` | See <https://claude.com/claude-code> | The session types that use Claude Opus |
| `lpm` | `npm install --global light-plan`. The conditions of a ticket need version 0.1.16 or later | Workers and squads that use a light-plan board |
| `opencode` | `npm install --global @opencode/cli@2.6.7` | To read the full text of an earlier conversation. The sessions use the OpenCode in `asm` |
| `cdec` | `pip install code-constraints` | The architecture checks of a squad |
| `pmt` | See the README of `pmt`, which installs it with `pipx` | The product documents of a squad |

You do not connect the accounts of the models now. The first start of an agent asks for them.

## 2. Start one session

A session type is a small set of files. Copy it into your project, change it if you want, then start it.

### Copy the files

Go to your project, and select a session type from the list:

```sh
asm session add
```

You can also give one or more names, for example `asm session add developer`. `asm session templates` prints all names:

| Session type | Work | Model |
| --- | --- | --- |
| `developer` | Code with tests | DeepSeek V4.1 Flash |
| `bug-fixer` | Troubleshoots and debugs. Proves the cause of a failure, and corrects it with a test | Claude Opus 5.6 |
| `technical-product-manager` | Questions your ideas, refines requirements and drafts the architecture, with you | Claude Opus 5.6 |
| `product-manager` | Requirements and stories in `docs` | Claude Opus 5.6 |
| `software-architect` | Designs and decisions in `docs` | Claude Opus 5.6 |
| `senior-developer`, `supervisor` | Members of a squad | Claude Opus 5.6, Claude Fable 5.2 |

The command copies two kinds of files:

| File in `.asm` | Content |
| --- | --- |
| `session_types/<name>.session.yml` | The model, the instructions, the packages, the permissions and the names of the guardrails |
| `guardrails/<name>/guardrail.yml` | A guardrail: a hook that checks the work. The agent cannot finish while a check fails |

The developers have the guardrail `tests`. The tool looks for the test command of your project and asks if it is correct.

### Start it

```sh
asm session new developer
```

If an account is missing, the command names it, and the login starts immediately. If the login does not succeed, the command asks if you want to try again:

| Account | Used by | What you do |
| --- | --- | --- |
| `opencode` | The developers, and the search sub-agent of all types | Select a login method. The models need OpenCode credit. The [free models](../features/model-accounts.md#free-models) need no account, but some providers keep or use your code |
| `claude-agent` | The types with Claude Opus | Log in to Claude Code in the browser, with your Claude subscription |
| `anthropic` | `supervisor` | Paste an Anthropic API key |

OpenCode and Claude Code keep the logins, so the next start asks nothing. A session with Claude Opus does not use `ANTHROPIC_API_KEY`, so Opus does not cost API money.

To replace an account, for example after a wrong key, use `asm login anthropic`.

### Look at the files and change them

The files belong to your project. The tool never replaces them, and a new version of the tool does not change them. Commit them to share them with your team.

| To change | Do this |
| --- | --- |
| The model | Change `model` and `effort` in `<name>.session.yml`. `npx opencode models`, in the folder of this repository, prints the names |
| The model of many session types | Give the model a name in `.asm/models.yml`, and write the name in each `model`. See [Model aliases](../features/model-aliases.md) |
| The model of the sub-agents | Change `opencode.agents` in `<name>.session.yml` |
| The instructions | Change `instructions` in `<name>.session.yml` |
| The assets of your project that the agent sees | Add `project_assets` to `<name>.session.yml`. See the next table |
| The model that writes the synopsis of each conversation | Add `synopsis_model` to `.asm/config.yml`, for example a cheap model. See [Find an earlier conversation](#find-an-earlier-conversation) |
| The model that judges the tool calls in the permission mode `auto` | Add `approval_model` to `.asm/config.yml`. See [Permission modes](../features/permission-modes.md) |
| The test command | Change `run` in `guardrails/tests/guardrail.yml`. All session types with this guardrail use the new command |
| The hooks | Add or delete an entry in `guardrails` in `<name>.session.yml`. An entry can have [its own options](../features/guardrails/session-options.md). To write a hook of your own, see [tutorial 7](tutorials.md#7-write-a-guardrail-in-typescript) |
| The settings of one language or domain | Change `flavors` in `<name>.session.yml`. See [Select flavors](#select-flavors) |
| The plugins | Put a `.ts` or `.js` file in `session_types/<name>/plugins`. See [Add a plugin](#add-a-plugin) |

All ready-made types have the same keys in the same order. The text in `instructions` gives the role, the skills to load, the rules, and the content of the last message.

The key `project_assets` is not in these files, because its default is correct for them. It does not contain instructions. It selects what the agent gets from your project, in addition to the session type:

| Value | The agent also gets |
| --- | --- |
| `instructions` (the default) | The file `AGENTS.md` of your project, or `CLAUDE.md` if there is no `AGENTS.md` |
| `none` | Nothing |
| `all` | The instructions, skills, sub-agents, plugins and MCP servers of your project, and your personal skills |

For example, these two lines in `<name>.session.yml` start the type with Claude Opus and your Claude subscription:

```yaml
model: claude-agent/opus
effort: high
```

To try a change without a change to the file, write only the changed keys in a different file. Then add `--overrides-file <path>` to the start command.

### Select flavors

A flavor adapts a session type to a language or a domain. Add its name after the session type with `+`. You can add more than one:

```sh
asm session new developer+python
asm session new developer+csharp+game-dev
```

`developer`, `senior-developer`, `bug-fixer` and `software-architect` have the flavors `python`, `typescript`, `csharp`, `game-dev` and `unity`. `asm session list` shows the flavors of your files.

The keys at the top of the file are the base, and each session uses them. A flavor adds its settings to the base. For example, this flavor in `developer.session.yml` adds a guardrail, a command and a text for work on a database:

```yaml
flavors:
  database:
    description: Work on the database
    instructions: |
      Write a migration for each change of a table. Never change an old migration.
    setup: [docker compose up --detach db]
    guardrails: [migrations]      # needs the file guardrails/migrations/guardrail.yml
```

- **A flavor can have** `description`, `instructions`, `apm`, `apm_commands`, `mcp`, `permissions`, `setup` and `guardrails`. The model and the other keys stay in the base, because two flavors could contradict each other.
- **Order:** the base comes first, then the flavors as you write them. The tool uses a repeated package or guardrail one time.
- **Permissions:** the last rule that matches decides. Thus a flavor can allow a command that the base denies.
- **An overrides file** comes after the flavors and replaces the full value of a key.

### Add the package of a tool

Some tools install their own skills, sub-agents and instructions with a command. Write these commands in `apm_commands`, in the base or in a flavor:

```yaml
apm_commands:
  - asm apm install                   # the skills of asm. The ready-made types have this line
  - cdec apm install
  - lpm apm install --type developer
```

- The commands run in the temporary folder of the session, before `apm install` and `apm compile`. Your project gets no file.
- The tool must be in `PATH`. No `--target` is necessary.
- Do not write these commands in `setup`. Those commands run later, and in your project.
- The package of `lpm` tells an agent to close its tickets. In a worker, the worker does that. Use this package for sessions that you start yourself.

### Add a plugin

Use a guardrail to block a tool call or to check the work. Use an OpenCode plugin for other changes, for example a new tool. This file, `.asm/session_types/developer/plugins/clock.ts`, gives the agent a tool that returns the time:

```ts
export default {
  id: 'clock',
  async setup({ tool }) {
    await tool.transform((tools) => {
      tools.add({
        name: 'current_time',
        description: 'Returns the present date and time',
        input: { type: 'object', properties: {} },
        options: { codemode: false },
        execute: async () => ({ content: new Date().toISOString() }),
      })
    })
  },
}
```

Only the sessions of this type load the plugin. OpenCode ignores a plugin with an error and shows no message. If the plugin has no effect, look for the cause:

```sh
grep "failed to load plugin" ~/.local/share/opencode/log/opencode.log
```

### Start the session

```sh
asm session list                   # the session types of your project and their flavors
asm session new developer+python   # starts the type with the files of your project
```

### Refine an idea before you build it

Start the type `technical-product-manager` without `--prompt`, because it asks you questions:

```sh
asm session new technical-product-manager
```

Describe your idea, or name a document with requirements to review. The agent asks numbered questions in rounds and recommends an answer for each one. To select the interview yourself, write one of these at the start of your message:

- `@grill-me` asks questions and writes no document.
- `@grill-with-docs` also writes the terms in `GLOSSARY.md` and the decisions in `docs/adr`.

Type `@`, not `/`. OpenCode sends `/grill-me` as normal text. The command `/skills` shows the full list.

The agent can edit only `docs` and the glossary with its edit tools. When you agree, it writes the requirements and the architecture. Commit these documents, so that the other sessions and the workers can use them.

The guide [Plan a product with Claude Fable 5.2](product-planning.md) shows the full way from the idea to the PRD and the architecture, with messages that you can copy.

### Find the cause of a failure

```sh
asm session new bug-fixer                              # finds the cause and corrects it
asm session new bug-fixer --guardrails-disable tests   # to find only the cause
```

For the second command, also write in your message that you want only the cause. Without `--guardrails-disable`, the guardrail `tests` keeps the agent at work while a test fails.

### Find an earlier conversation

A new session does not remember an earlier one. But at the end of each session, `asm` writes an entry in `.asm/conversations/index.yml`: the id, the title, a synopsis and the tickets. The file `<id>.yml` beside it lists the documents that the agent read and changed.

The agents of the ready-made types have the skill `asm-conversations`, so you can ask them in a new session:

```text
Look up our earlier conversations. Why did we change src/parser.ts?
```

You can also search yourself:

```sh
grep -l "src/parser.ts" .asm/conversations/ses_*.yml        # the conversations that used this file
grep -w -B 8 -A 3 "APP-4" .asm/conversations/index.yml      # the conversations of a ticket
```

- Git ignores the index, because the full text of a conversation is only on your computer.
- The model of the session writes the synopsis. To use a cheap model for it, add this line to `.asm/config.yml`: `synopsis_model: anthropic/claude-haiku-5-5`. This model then gets short parts of each conversation.
- To give the skill to your own agent, for example Claude Code, run `asm apm install --target claude` in your project.

[Tutorial 19](tutorials.md#19-find-an-earlier-conversation) shows each step.

### Which files a session uses

`asm session new` always uses the files of your project when they exist. If your project does not have the type, the command copies the files first and starts immediately. Without a name, it shows a list.

## 3. Create a squad

A squad works on the tickets of a [light-plan](https://www.npmjs.com/package/light-plan) board (`lpm`). The assignee of a ticket decides which model does the work:

| Member | Work |
| --- | --- |
| Developers | General code |
| Senior Developer | Designs, failing tests, difficult and critical code, and help for the developers |
| Troubleshooter | Defects: the cause, its proof and the correction |
| Product Manager | The documents and the release of each feature |
| Supervisor | Approves designs, and reviews each feature. It writes no code |
| You | The requirements, the critical decisions, and the review of each epic |

Each agent has its own worktree. Each feature has one branch, and the agents work on it one after the other. An approved feature goes into your local `main`. No agent pushes, and the project needs no remote.

Your project needs a branch `main` and tests that pass.

### Prepare the project

Skip a command if the project has its files already:

```sh
cdec init --lang python --source src     # the rules of the architecture, in .cdec
pmt init                                 # the documents of the product, in docs/product
```

### Create the board

```sh
asm lpm init
```

The command asks for the test command, and for the folders with the source code, the tests and the demos. Then it asks for the files that only you can approve. It shows the command that the tickets run without a question, and asks one time to approve it.

The board has a type of ticket for each step, and named conditions such as `tests-fail`. A condition is a check that must pass before the ticket closes. See [Squad board](../features/squad-board.md).

Then add yourself, so that `lpm` knows who approves:

```sh
lpm new person "Human Supervisor"
lpm me "Human Supervisor"
```

`lpm me` tells `lpm` who uses this checkout. It writes your name in `.lpm/local.json`, which git ignores, so each person runs it one time on their computer.

If the project has a board, `asm lpm init` stops and changes nothing. A squad also works on a different `lpm` board, for example of the template `scrum`. The types and the named conditions of this guide are then absent.

### Create the squad file

Give the squad a name, and name one or more developers with their flavors:

```sh
asm squad new shop developer+python
```

The command writes the squad file `.asm/squads/shop.squad.yml`. It also creates the session types, the guardrails, the settings for worktrees, and the members on the board. It never replaces a file.

### Look at the squad file

The squad file is for agents what a Compose file is for containers. It starts with an explanation of each key. This is a squad with two Python developers and names of our own:

```yaml
description: Builds the web shop
agents:
  ada:
    role: Python Developer
    session_type: developer+python
    escalate: grace
    max_cost: 10
  linus:
    role: Python Developer
    session_type: developer+python
    escalate: grace
    max_cost: 10
  grace:
    role: Senior Developer
    session_type: senior-developer+python
    escalate: margaret
    ticket_timeout: 90m
  margaret:
    role: Supervisor
    session_type: supervisor
    escalate: Human Supervisor
    commit: false
    ticket_timeout: 30m
    max_cost: 40
```

- **The name of an agent**, for example `ada`, is its identity on the board, its worktree and its branch.
- **The role** is a group on the board. A ticket for `Python Developer` goes to the first free agent with this role. A ticket for `ada` goes only to `ada`.
- **`escalate`** names the helper. Another agent gets a help ticket, and the first ticket waits for it. A person gets the ticket with the flag `help`.
- **An agent and a role need different names.** The board ignores the case, so `supervisor` and `Supervisor` are one name. The new file thus gives no role to the agent `supervisor`.

`asm squad new` calls the agents `python-developer`, `senior-developer`, `troubleshooter`, `product-manager` and `supervisor`. The senior developer and the troubleshooter get the flavors of all developers.

**Before you use other names,** delete the old members from the board. `lpm team` shows their ids, and `lpm rm <id>` deletes one. If the old person `supervisor` stays, the board refuses the role `Supervisor` of the example.

### Select the board

Skip this part if the board is in your project.

By default, all agents use the board of the main checkout, also when git puts a copy of the board in their worktrees. To use a different board, write its folder in the squad file:

```yaml
description: Builds the web shop
board: ~/boards/shop            # the folder that contains .lpm
agents:
```

- `asm squad new shop developer+python --board ~/boards/shop` writes this key for you.
- A worker file and a session type can also have the key `board`. The worker file has priority over the session type.
- A relative path starts from the project folder of the main checkout, so it is the same folder in each worktree.
- If the path is different on each computer, do not write the key. Set the variable `LPM_BOARD_PATH`.
- For your own `lpm` commands, go to the folder of the board or set `LPM_BOARD_PATH`.

### Use a different work queue

Skip this part if you use a light-plan board.

`asm` gets its tickets from a command. To use a different work queue, write a small program, and name it in `provider` for each agent:

```yaml
description: Builds the web shop
agents:
  ada:
    session_type: developer+python
    escalate: grace                              # an agent of this file, or the name of a person
    provider: { command: [node, tools/queue.mjs] }
  grace:
    session_type: senior-developer+python
    provider: { command: [node, tools/queue.mjs] }
```

- The program gets one JSON object on its input and prints one JSON object. The [contract](../architecture.md#the-provider-contract) has the three operations.
- It starts in the project folder of the main checkout, and gets the name of the agent in `identity`.
- It must return `turns` for each ticket, because agents of a squad have the limit `max_turns: 3`.
- The squad then needs no board and no `lpm`. Write the squad file yourself, because `asm squad new` adds the agents to a board.
- The ready-made type `supervisor` works with a light-plan board. For a different queue, change its `instructions`.

### Commit the files

Before you commit, look at these files:

| File in `.asm` | Look at |
| --- | --- |
| `guardrails/tests/guardrail.yml` | Is this the test command of the project? |
| `guardrails/approval-paths/guardrail.yml` | Do the two lists name each file that only a person can approve? |
| `config.yml` | Add files that git ignores and that the tests need, for example `copy: [.env]` |

The agents use the files of the local `main`, so commit them there:

```sh
git add .gitignore .asm .cdec pmt.yml docs/product
git commit -m "Add a squad of agents"
```

## 4. Write the first feature

Plan the feature together with an agent:

```sh
asm session new technical-product-manager
```

Describe the feature, and write for example: "Write the requirements with `pmt`. Then plan the feature on the board with the skill `asm-assign-tickets`." The agent asks questions first. Then it creates the tickets, their assignees and their conditions.

This is a feature that needs a design. Each ticket waits for the one before it:

| Ticket | Assignee | Closes when |
| --- | --- | --- |
| `review` of the requirements | You | You approve |
| `design` | Senior Developer | A `cdec` proposal exists, and no source file changed |
| `review` of the design | Supervisor. You, for a critical change | The reviewer approves |
| `scaffold` | Senior Developer | The plan is locked, and the code has its classes |
| `test` | Senior Developer | The new tests fail |
| `implementation` | Developer | All tests pass, and no test changed |
| `documentation` | Product Manager | `pmt check` passes, and the feature has the status `released` |
| Review of the feature | Supervisor | The conditions of the feature pass, and its branch is in `main` |

A feature without a new class or dependency has no `design`, no second `review` and no `scaffold`. A bug in a released feature has only a `bug` ticket and a `documentation` ticket.

### Look at the plan

A ticket closes only when its conditions pass, and `asm` does not report an absent condition. Thus look at the plan before you start:

```sh
lpm ui                            # the board in the browser
lpm conditions list APP-6         # the conditions of a ticket
```

- Each ticket needs conditions, an assignee and the status `ready`. Change the status last, because an agent can then take the ticket immediately. No agent takes a ticket with the status `backlog`.
- The document of the feature in `docs/product` needs the id of the feature in `tickets`. Commit it to `main`.
- Two features with a design need a dependency between them, because a project has one locked plan.
- Each `review` for you needs the condition `human`. Without it, an agent could close the ticket.

Your own agent can use the same skills, and can set up or change the squad for you:

```sh
asm apm install --target claude
```

If your project has a squad of an earlier version, with pull requests on GitHub, its files do not change. The skills now describe only the way with the local `main`. The skill `asm-set-up-squad` has the steps to update such a squad.

## 5. Start the squad

Run this command in the main folder of the project:

```sh
asm squad up shop                          # all agents
asm squad up shop python-developer         # only the agents that you name
```

It first asks for the accounts that are missing, one time for all agents. Then it adds new agents and roles of the file to the board, and starts each agent in the background, in its own worktree. Then the **cockpit** opens. [Step 6](#6-see-and-control-the-agents) explains it.

- The first start creates the worktrees in `../<project>-worktrees/`. Do not edit files there.
- Keep your main folder on the branch `main`. Each approved feature goes there, so its files change while the squad works. Your uncommitted changes in other files stay.
- If the project has a remote, run `git pull` before the start and `git push` after it.
- `q` closes only the cockpit. The agents continue. `asm cockpit shop` opens it again.
- `asm squad down shop` stops all agents. Each one saves its unfinished changes in a local branch and returns its ticket to the queue.
- If one agent stops with an error, the others continue. Press `l` on that agent to read the reason, and `s` to start it again.
- In a script without a terminal, the command prints the lines of the agents and waits until they stop.

For the first run, start one or two agents and look at them: `asm squad up shop product-manager python-developer`. When their work is good, press `s` on the others.

## 6. See and control the agents

```text
shop · 2 of 4 working · 2h 14m · today $18.42 · all time $143.90

NEEDS YOU
  APP-31  Cart rounding                    parked by you   senior-developer   12m

  WORKERS           MODEL       TICKET  DOING                       TIME  COST
> python-developer  sonnet-5-6  APP-33  edit src/cart.py 4s         18m   $1.20
  senior-developer  opus-5-6    APP-35  runs the checks 40s         52m   $6.75
  supervisor        opus-5-6    -       waits for a ticket          9m    $2.10
  troubleshooter    opus-5-6    -       stopped                     -     $0.00

COMPLETED                               UPCOMING
APP-30  done       24m    $2.31  ×2     APP-34  ready         Python Developer
APP-29  escalated  1h 1m  $5.02  ×1     APP-36  after APP-34  Senior Developer
enter open · m message · i interrupt + message · o open conversation · f finish · p park · k kill
```

Select a line with the arrow keys. Enter opens one agent: its last message, its last tool calls, its changed files and the checks that blocked it. Esc goes back. The last line shows the keys that you can use now.

| You want to | Key | What occurs |
| --- | --- | --- |
| Correct an agent | `m` | It reads your message after its present command, and continues |
| Stop a wrong command | `i` | The command stops, and the agent reads your message |
| Talk with an agent | `o` | The live conversation opens in OpenCode. Ctrl+C goes back to the cockpit, and the agent continues alone |
| Stop after this ticket | `f` | The agent completes its ticket, then it stops |
| Stop now, and continue later | `p` | The agent writes a handover note, and `asm` saves the work in a branch |
| Stop immediately | `k`, then `y` | The agent and its command end, and `asm` saves the work as it is |
| Do this for the full squad | `F`, `P`, `K` | The same for each agent that runs |
| Continue a stopped ticket | `r` on the ticket in NEEDS YOU | You can write a message. The next agent continues from the saved files, the note and your message |
| Start a stopped agent | `s` | The agent takes the next ticket |
| Do more tickets at the same time | `c` | A temporary copy starts, for example `python-developer-2`. The squad file does not change |
| Read the lines of an agent | `l` | The log opens. `q` closes it |

- A parked or killed ticket waits for you. No agent takes it before you press `r`.
- "no price" means that OpenCode knows no price for the model. A subscription can also show `$0.00`.
- After a crash or a restart of the computer, the agent shows "crashed". Press `r` on its ticket, or start the agent. `asm` saves its work first.

## 7. Follow the board and decide

```sh
lpm task next                 # the approvals and the epics that wait for you
lpm flag list                 # the tickets that wait for your answer
lpm comment APP-3 --list      # the history of a ticket. Each report of an agent ends with the id of its conversation
git log --first-parent main   # the merged features
asm stats                     # cost, tokens and failures for each session type
```

**To approve,** close the ticket. The next ticket then starts:

```sh
asm lpm review APP-6                            # only for a design: opens it in cdec, in the worktree "review"
lpm set APP-6 --set decision=approved
lpm task done APP-6
```

**To refuse a design,** create a new `design` and a new `review` first, and connect the waiting ticket to the new `review`. Then set the decision `rejected` and close your ticket. The skill `asm-review-feature` has the commands, so you can ask your own agent to do it.

When the supervisor asks for help with a feature, answer in a comment and return the review:

```sh
lpm comment APP-3 "Use the formal form of the greeting."
lpm flag clear APP-3 --comment "Answered."
lpm move APP-3 --status to_review --assignee "supervisor"
```

For a different ticket, use `--status ready` and the name of its developer.

## Change the sessions and the squad

**Different instructions.** Write them in `<name>.session.yml`. The agent gets them in addition to the instructions of the packages:

```yaml
instructions: |
  Write each public function with a docstring.
  Do not change the folder legacy.
```

**A different model, test command or hook.** See [step 2](#look-at-the-files-and-change-them). The workers use the same files. [Tutorial 3](tutorials.md#3-use-a-cheap-model-for-the-easy-tasks) explains the models of the sub-agents.

**One more agent.** Add it to the squad file, and add its flavors to the senior developer, for example `session_type: senior-developer+python+csharp`. The next `asm squad up` adds the agent to the board. A project can have several squad files. Give each agent a different name in all of them.

**Agents that decide alone.** Agents ask by default: a developer asks its helper, and the supervisor asks you. For a squad that works when you are not there, add one line to the squad file, beside `agents`:

```yaml
autonomy: auto
```

Each agent then decides when a requirement is not clear, and its comment on the ticket lists the assumptions. If an agent cannot do a ticket, the ticket waits for you with the flag `help`, and the agent takes the next ticket. To let one agent ask, for example the supervisor, write `autonomy: ask` in its entry. In a session type, the same key applies to sessions that you start yourself. `--autonomy auto` changes one session.

**Agents with fewer permissions.** By default, `permission_mode: allow_all` allows each tool call that no `deny` rule refuses. For more control, write this line in the squad file, beside `agents`, or in the entry of one agent:

```yaml
permission_mode: accept_edits
```

An agent can then read and edit the project. Each command and each MCP tool needs an `allow` rule in `permissions` of its session type, for example `- { action: shell, resource: "npm test*", effect: allow }`. Without the rule, the call is refused, because nobody is present to approve it. The agent gets the reason. Give the agent a rule for each command that its instructions need, such as `lpm *`.

To write no rule for each command, let a model judge the calls that are not clearly safe. Add the model to `.asm/config.yml`, and use `permission_mode: auto` in the squad file:

```yaml
approval_model: anthropic/claude-haiku-5-5
```

The model gets the ticket and the exact call. It refuses, for example, a change outside the project or a push. The agent gets the reason and continues. This is not a sandbox, because the model can make a mistake. `asm stats` and `max_cost` do not include its cost. Keep a `deny` rule for each command that must never run.

A worker does not start with the modes `manual` and `plan`. They are for a session that you start yourself. See [Permission modes](../features/permission-modes.md).

**A worker without a squad.** `asm worker new <name>` creates a worker file with comments to fill in. `asm worker new <name> --interactive` asks you the questions.

**A session type of your own.** Copy a file in `.asm/session_types`, for example to `reviewer.session.yml`, and change it. The text before `.session.yml` is the name of the type. Keep the order of the keys and the form of `instructions`, so that you can compare the files.

**You want to review each feature yourself.** Assign the features to yourself. No agent then merges. Run `git merge --no-ff feature/<id>` in your main folder, then `lpm task done <id>`.

## Limits that you must know

- **The rules are not a sandbox.** An agent runs shell commands with your rights. The rules prevent mistakes, not an attack.
- **`max_cost` is not exact.** The worker reads the cost between two tickets, and a restart starts at 0 again. A subscription reports no cost. Also set a limit at your model provider.
- **A review that declares no problem merges the feature.** The conditions of the feature must pass, but no check finds a supervisor that did not look at the commits.
- **Unity tests are slow and need the Unity CLI.** When the editor has the project open, the tests also need the package `com.unity.pipeline`. Each worktree imports the project again.
- **A squad needs the project in the root folder of its repository.** In a subfolder, the developers do not get the merged work, and the supervisor does not start.
- **A crashed worker.** Its ticket stays `in_progress` or `in_review`. Start the agent again, or press `r` on the ticket in the cockpit.
- **Nothing starts a squad again by itself.** After a restart of the computer, run `asm squad up`.
- **One computer.** All workers use the same board folder. Nothing deletes old branches.

## When something is wrong

| Symptom | Cause and solution |
| --- | --- |
| `needs the account ... Connect it in a terminal` | The command ran without a terminal, or with `--yes`. Run the command `asm login <provider>` that the message contains. |
| `does not offer the model` | The account is connected, but its list does not contain the model. Add credit, or correct the name. If you start anyway, a session in the terminal can use a different model, also a free one. To use a different account, answer no to `Start anyway?`, and the command offers the login. |
| The session starts, and the model refuses the key | OpenCode accepts a wrong key at the login. Replace it with `asm login <provider>`. |
| `This needs the program "lpm"` | Run `npm install --global light-plan`. |
| `There is no light-plan board` | Run `asm lpm init` in the project. |
| `The worktree command failed`, with `lpm worktree link` | An earlier version wrote this command. Delete it from `run` in `.asm/config.yml`. |
| `The key "board" names ...` | The folder has no board. Write the folder that contains `.lpm`. |
| `The project folder has uncommitted changes` | The worktree is not clean. Run `git -C ../<project>-worktrees/<worker> status`. |
| A developer gets no ticket | The ticket needs the status `ready`, the correct assignee, no flag, and finished dependencies. |
| A comment says that the agent did not declare a result | The agent stopped without a report, for example with a question. The comment has its last message. Answer in a comment, or make the ticket more exact. |
| A ticket has the flag `help`, and its comment names `max_turns` | Agents took it 3 times. Write your decision in the ticket. Then run `lpm flag clear <id>` and `lpm move <id> --status ready`. For a feature, use `--status to_review`. |
| The supervisor gets no review | The feature needs the supervisor as its assignee, and each ticket in it must be done. |
| The skill `asm-conversations` finds a conversation, but cannot read it | Install `opencode` globally. See [Install the tools](#1-install-the-tools). A conversation of a different computer has no text here |
| `"asm apm install" failed` at the start of a session | The commands `asm` and `apm` must be in `PATH`. After an update of Node, run `npm link` again in the folder of `asm` |
| `The session type ... is of an earlier version` | Its `setup` uses `origin/main`. The message names the files to move. |
| `No current user set` | Run `lpm me "Human Supervisor"`. |
| `The main checkout ... is not on the branch main` | Run `git switch main` in your main folder, then return the review. |
| A worker waits for a branch | A different worktree uses it. `git worktree list` shows which one. If its worker crashed, start that agent again. |
| The worker stops with exit code 1, or the cockpit shows `stopped with an error` | The log has the reason. Press `l` in the cockpit. Frequent causes are a wrong API key and a `setup` command. |
| Each ticket escalates | Run the command of the guardrail `tests` in the worktree. If it fails there without a change, a file is absent. Add it to `link` or `copy` in `config.yml`. |
