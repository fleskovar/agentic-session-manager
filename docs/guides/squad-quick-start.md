# Quick start: a squad of agents

This guide sets up a squad that develops a project:

| Member | Model | Work |
| --- | --- | --- |
| Developer agents (2 or more) | A fast model | Each one writes the code of one feature, ticket by ticket, in its own worktree |
| Lead agent | A more advanced model | Reviews each finished feature. It opens and merges the pull request, or it creates correction tickets |
| You | - | Write the features and the tickets, review the epics, and answer the questions that the lead cannot answer |

The members do not send messages to each other. They talk through the tickets of a [light-plan](https://www.npmjs.com/package/light-plan) board (`lpm`): the assignee shows who does the work, and the comments contain the history.

```text
 you: a feature (assignee: lead) with its tickets (assignee: one developer)
                              |
                              v
   +----------> developer agent: code, tests, one local commit for each ticket
   |                          |
   |                          v  all tickets of the feature are done
   |            lead agent: reviews the full feature
   |              |           |            |
   +--------------+           |            +--> ask_for_help: you, flag "help"
   correction tickets         v
                push, pull request, merge: the feature is done
                              |
                              v  all features of the epic are done
                        you: review the epic
```

**Who decides what.** `lpm` offers a finished feature or epic to its assignee as a review. You thus select the reviewer when you assign the feature. `agent` denies `git push` to each worker. Only the session type of the lead has a rule that allows it, and only for branches with the name `feature/...`. The tool contains no code for GitHub: the instructions of the lead tell it which commands to use.

> **Tested:** the files and the commands of steps 2 to 8, except `gh pr list` in step 8. The test used a scripted model, a local git repository as the remote, and a stand-in for `gh`.
>
> **Not tested:** a real model, real pull requests on GitHub, and the section "Choices". Do the first run on a test repository, and look at it while it works.

## 1. Install the tools

You need Node 24 or later, `git`, and:

| Tool | Command |
| --- | --- |
| `agent` | In the folder of this repository: `npm install`, then `npm link` |
| `lpm` | `npm install --global light-plan` |
| `apm` | See <https://github.com/microsoft/apm> |
| `gh` | See <https://cli.github.com>. Then run `gh auth login` |

Give the squad access to the models. For Anthropic, set `ANTHROPIC_API_KEY` in each terminal that starts a worker.

## 2. Prepare the project

Start in the folder of your project. It needs a branch `main`, a remote `origin` on GitHub, and a test command that passes. This guide uses `npm test`.

Create the board and the members:

```sh
lpm init --template scrum --local --prefix APP
lpm new person "You"
lpm new person "Developer 1"
lpm new person "Developer 2"
lpm new person "Lead"
```

`lpm` numbers the members in this order: you are `RS-1`, the developers are `RS-2` and `RS-3`, and the lead is `RS-4`. The files below use these ids. `lpm team` shows them.

## 3. Create the developers

Create `.agent_sessions/session_types/developer/session.yml`:

```yaml
description: Implements one ticket with tests
model: anthropic/claude-sonnet-5-6
apm:
  - fleskovar/agent_assets/packages/software-developer
permissions:
  - { action: shell, resource: "gh *", effect: deny }
setup:
  - git fetch --quiet origin
  - git merge --quiet --ff-only origin/main || true   # get the merged features of the other developers
guardrails: [tests]
```

- `apm` lists the packages with the skills and the sub-agents of the developer. Use your own packages, or delete the key.
- `setup` runs before each ticket. The merge changes nothing while the branch has commits that `main` does not have. That is the case in the middle of a feature.

Create `.agent_sessions/guardrails/tests/guardrail.yml`. The developer cannot finish while the tests fail:

```yaml
description: All tests pass
use: command
options: { run: npm test }
```

Each developer has its own worker file, because each one has its own id. Create `.agent_sessions/workers/developer-1.yml`:

```yaml
session_type: developer
identity: RS-2
provider: { command: [agent, provider, lpm] }
idle_timeout: 8h
ticket_timeout: 60m
max_cost: 40     # US dollars, then this worker stops
max_turns: 3     # then the ticket waits for you
escalate: { to: RS-4, kind: agent, support_ticket: true }
```

Create `.agent_sessions/workers/developer-2.yml`:

```yaml
session_type: developer
identity: RS-3
provider: { command: [agent, provider, lpm] }
idle_timeout: 8h
ticket_timeout: 60m
max_cost: 40     # US dollars, then this worker stops
max_turns: 3     # then the ticket waits for you
escalate: { to: RS-4, kind: agent, support_ticket: true }
```

When a developer cannot finish a ticket, `support_ticket` creates a help ticket for the lead. The first ticket waits for the answer, and then the same developer continues.

## 4. Create the lead

The lead uses a more advanced model. It has no edit tool, so it cannot correct the code of a developer itself.

Create `.agent_sessions/session_types/lead/session.yml`:

```yaml
description: Reviews features and merges them
model: anthropic/claude-opus-5-6
effort: high
apm:
  - ./package
permissions:
  - { action: edit, resource: "*", effect: deny }
  - { action: shell, resource: "git push origin feature/*", effect: allow }   # the only permitted push
setup:
  - git fetch --quiet origin
  - git reset --quiet --hard origin/main   # the lead has no work of its own in this folder
guardrails: [read-only, published]
```

The entry `./package` is a local package with the instructions of the lead. Create `.agent_sessions/session_types/lead/package/apm.yml`:

```yaml
name: lead
version: 1.0.0
```

Create `.agent_sessions/session_types/lead/package/.apm/instructions/lead.instructions.md`:

```markdown
---
description: How the lead reviews and plans
applyTo: "**"
---

You are the lead of a squad of developer agents. You never change files.

## When the ticket is a review of a feature

The folder contains the newest `main`. The comments of the child tickets contain the commits. The last commit contains the work of all child tickets.

1. Run `git merge --no-edit <last commit>`. The folder then contains `main` with the feature. If there is a conflict, run `git merge --abort` and request a change: "Run `git merge origin/main`, correct the files with conflicts, and run `git add` on them. Do not commit".
2. Read the change with `git diff origin/main`. Compare it with each acceptance criterion of the feature and of its tickets. Run the tests.
3. Check that the documentation describes the new behaviour. Missing documentation is a reason to request a change.

If the feature is correct, publish it. Your session has the permission for these commands:

1. `git branch --force feature/<id> <last commit>`
2. `git push origin feature/<id>`
3. `gh pr create --head feature/<id> --base main --title "<id>: <title>" --body "<what changed, and how you checked it>"`
4. `gh pr merge feature/<id> --merge`. Do not use `--squash`, because the branch of the developer must stay a part of `main`.

If a command fails, call `ask_for_help` with its output.

If the feature is not correct, do not push. Create one correction ticket for each problem:

1. Write the body to a file in the folder of `mktemp -d`: the file, the problem and the expected behaviour.
2. `lpm new bug "<title>" --parent <feature id>`
3. `lpm set <new id> --body-file <file>`
4. `lpm move <new id> --status ready --assignee <the assignee of the other child tickets>`
5. After the last ticket, run `git reset --hard origin/main`.

You get the review again when the corrections are done.

## When the ticket asks for help

The title starts with "Help with". Read the ticket that it names, its comments and the branch in the comments. Write the solution in a comment: `lpm comment <that id> "<what the developer must do>"`. Then finish.

## Next steps

After a merge, decide if the project needs more work: a missing test, a document, a defect outside the feature. Search the board first. Then create a ticket for each item with the status `backlog`, and leave the decision to a person.

## When to ask for help

Call `ask_for_help` when a requirement is not clear, or when a change is a risk for data or security. A person then gets the ticket.
```

Create `.agent_sessions/guardrails/read-only/guardrail.yml`:

```yaml
description: The lead changed no file
use: command
options: { run: 'test -z "$(git status --porcelain)" || { git status --short; echo "Restore these files."; exit 1; }' }
```

Create `.agent_sessions/guardrails/published/guardrail.yml`. Without it, the lead could approve a feature and forget to merge it:

```yaml
description: Each commit that the lead reviewed is in main
use: command
options: { run: 'git fetch --quiet origin && test -z "$(git log --no-merges --oneline origin/main..HEAD)" || { echo "main does not contain the reviewed commits. If you approve them, merge the pull request. If you request changes, create the correction tickets and run: git reset --hard origin/main"; exit 1; }' }
```

Create `.agent_sessions/workers/lead.yml`:

```yaml
session_type: lead
identity: RS-4
provider: { command: [agent, provider, lpm] }
commit: false
idle_timeout: 8h
ticket_timeout: 30m
max_cost: 40
max_turns: 3     # two rounds of corrections, then the feature waits for you
escalate: { to: RS-1, kind: person }   # you
```

## 5. Prepare the worktrees

Create `.agent_sessions/config.yml`:

```yaml
worktree:
  link: []                       # for example [node_modules]
  copy: []                       # for example [.env]
  run: ["lpm worktree link"]     # the agents in a worktree can read the board
```

The workers use the files of `origin/main`, so commit these files and push them:

```sh
git add .gitignore .agent_sessions
git commit -m "Add a squad of agents"
git push origin main
agent session list
```

`agent session list` prints `developer` and `lead`. If a file has an error, the message names the file and the key.

## 6. Write the first feature

`lpm` puts a story in a feature, a feature in an epic, and an epic in a program:

```sh
lpm new program "My product"
lpm new epic "First version" --parent APP-1 --assignee RS-1
lpm new feature "Greetings" --parent APP-2 --assignee RS-4
lpm new user_story "Greet a person by name" --parent APP-3 --assignee RS-2
lpm new user_story "Greet in Spanish" --parent APP-3 --assignee RS-2 --depends-on APP-4
```

The assignees decide who does what:

- **The assignee of a feature reviews it.** Use `RS-4` for the lead, or `RS-1` to review it yourself.
- **The assignee of an epic reviews the epic**, after all its features are done.
- **One developer gets all tickets of a feature.** The commits of the feature are then in one branch.
- **A developer has one feature at a time.** Connect its next feature to the present one: `lpm new feature "<title>" --parent APP-2 --assignee RS-4 --depends-on APP-3`. The next feature then starts after the merge. Without this, a pull request can contain commits of a feature that nobody reviewed.
- **Features of different developers run in parallel.**

Write the body of each feature and ticket in a file outside the project, for example `~/greet.md`:

```markdown
As a **visitor**, I want **a greeting with my name**, so that **the page feels personal**.

## Acceptance Criteria

- [ ] `greet("Ana")` returns `Hello, Ana!`.
- [ ] `greet("")` throws an error.

## Definition of Done

- [ ] Tests cover each criterion.
- [ ] `README.md` shows an example.
```

Then set the body, and start each ticket with the status `ready`:

```sh
lpm set APP-4 --body-file ~/greet.md
lpm move APP-4 --status ready
```

The body is the most important input of the squad. State what must be true at the end, not how to write the code.

## 7. Start the squad

Use one terminal for each worker. Start all of them in the main folder of the project, not in a worktree:

```sh
agent run developer-1 --worktree dev-1
```

```sh
agent run developer-2 --worktree dev-2
```

```sh
LPM_USER=RS-4 agent run lead --worktree lead
```

- The first start creates the worktrees in `../<project>-worktrees/`. Later starts use them again.
- To add a developer, add a person, a worker file and a worktree with a new name.
- Ctrl+C stops a worker. It saves the unfinished changes in a local branch and returns the ticket to the queue.
- Do not edit files in these worktrees. Each worker owns its folder.

## 8. Follow the work and decide

```sh
LPM_USER=RS-2 lpm task next   # the queue of developer 1
LPM_USER=RS-1 lpm task next   # the epics that wait for your review
lpm flag list                 # the tickets that wait for your answer
lpm comment APP-3 --list      # the history of a ticket
gh pr list                    # the open pull requests
agent stats                   # cost, tokens and failures for each session type
git pull origin main          # your main folder does not follow the merges by itself
```

When the lead asks you for help with a feature, the feature has the flag `help` and your id. Answer in a comment, then return the review:

```sh
lpm comment APP-3 "Use the formal form of the greeting."
lpm flag clear APP-3 --comment "Answered."
lpm move APP-3 --status to_review --assignee RS-4
```

For a different ticket, use `--status ready` and the id of its developer.

## Choices

**You want to merge yourself.** Delete the command `gh pr merge` from the instructions of the lead. Tell the lead to call `ask_for_help` with the text "approved, please merge" after it opened the pull request. Then add `- { action: shell, resource: "gh pr merge*", effect: deny }` to its permissions. After the merge, run `lpm flag clear`, then `lpm task done <feature id>`.

**You want to review each feature yourself.** Assign the features to `RS-1`. No agent can then push.

**A developer can push too.** Add a rule that names the branches to its session type, for example `- { action: shell, resource: "git push origin draft/*", effect: allow }`. A rule such as `resource: "*"` does not allow a push in a worker, so nobody gives this right by accident.

**The lead must approve on GitHub.** GitHub does not permit an account to approve its own pull request. Give the lead a second account: start its worker with a different `GH_TOKEN`, and add `gh pr review feature/<id> --approve` to its instructions.

**A model for each level of difficulty.** The package `agent-orchestrator` in `fleskovar/agent_assets` has a squad with four models: search, general code, difficult code and supervision. It contains the session types, the worker files and the rules that select the role for a ticket. To use a Claude subscription, select a model of the provider `claude-agent`. Do not set `ANTHROPIC_API_KEY` in that terminal, because Claude Code uses the key first.

**Different models.** Change `model` and `effort` in `session.yml`. To use a stronger model only for some tickets, use `route` in the worker file. See [Worker](../features/worker.md). To use a cheaper model for the sub-agents, see [tutorial 3](tutorials.md#3-use-a-cheap-model-for-the-easy-tasks).

## Limits that you must know

- **The rules are not a sandbox.** An agent runs shell commands with your rights. The rules prevent mistakes, not an attack. Use a separate computer or a container for work without supervision, and protect the branch `main` on GitHub.
- **`max_cost` is not exact.** The worker reads the cost between two tickets, so the last session can go above it. It counts one run of one worker, and a restart starts at 0 again. Also set a spending limit at your model provider.
- **A review without a result closes the feature.** The worker closes a reviewed feature when the lead finishes and there is no correction ticket. The guardrail `published` finds a merge that the lead forgot. It does not find a lead that did not look at the commits.
- **One computer.** The guide assumes that all workers use the same board folder.
- **A stopped process.** If a worker process is killed, its ticket stays `in_progress` or `in_review`. Run `lpm move <id> --status ready`, or `--status to_review` for a review.
- **Old branches.** Nothing deletes the branches `feature/...` or the local branches `agent/...-attempt-...`.

## When something is wrong

| Symptom | Cause and solution |
| --- | --- |
| `The project folder has uncommitted changes` | The worktree is not clean. Run `git -C ../<project>-worktrees/dev-1 status`. |
| A developer gets no ticket | The ticket needs the status `ready`, the correct assignee, no flag, and finished dependencies. A feature that this one depends on can wait for its review. |
| A ticket has the flag `help`, and its comment names `max_turns` | Agents took it 3 times. Write your decision in the ticket, then run `lpm flag clear <id>` and `lpm move <id> --status ready`. For a feature, use `--status to_review`. |
| The lead gets no review | The feature needs the lead as its assignee, and each ticket in it must be done. |
| The lead cannot push | The rule compares the text of the command. The command must start with `git push origin feature/`. |
| The worker stops with exit code 1 | It prints the reason. Frequent causes are the credentials of the model and a `setup` command. |
| Each ticket escalates | Run `npm test` in the worktree. If it fails there without a change, the worktree misses a file. Add it to `link` or `copy`. |
