# Worker

A person starts a worker, and the worker does the tickets of a queue with no person present. A finished ticket has one local commit. A ticket that the worker cannot finish goes to a different agent or to a person.

## Behavior

- `asm run <name>` reads `.asm/workers/<name>.yml`. It also accepts the path of a file, or `<squad>/<agent>` for one agent of a [squad](squads.md).
- `asm session new <type> --worker <name>` does the same with a different session type.
- The command `agent` of the earlier version in `provider` stops the start. The message gives the new command, `asm`.
- The worker does not start when the project folder has uncommitted changes. It ignores `.lpm`.
- The worker checks the [model accounts](model-accounts.md) before it asks for a ticket, also those of each `route`. Then it checks the [packages of the guardrails](guardrails/packages.md) in the same way.
- Each ticket gets a new session. The worker commits only after the agent [declares its result](#result-of-a-ticket) and all `stop` guardrails allow.
- The `setup` commands run before the worker reads the start commit. They can thus update the branch.
- The agent can commit. The worker joins these commits into one commit for the ticket. With `commit: false`, the session denies `git commit`, because nobody would check these commits.
- The author name of each commit is the `identity` of the worker.
- A worker session denies `git push`. A rule of the session type that starts with `git push` has priority, for example `{ action: shell, resource: "git push origin feature/*", effect: allow }`. A rule for all commands does not.
- The commit of a ticket keeps a merge that the agent made. A merge that still has conflicts escalates the ticket.
- These results start an escalation: a failed guardrail, `ask_for_help`, no declared result, `ticket_timeout` and a failed commit.
- The worker saves unfinished changes in the local branch `agent/<ticket>-attempt-<n>`. Then it restores the start state.
- `lpm` is necessary only for the provider `asm provider lpm`. Each program that obeys the [contract of a provider](../architecture.md#the-provider-contract) can replace it in `provider`.
- The provider `asm provider lpm` does not take a ticket that has the default status of the board, for example `backlog`. The ticket starts when a person or an agent gives it the status `ready`. The option `ready_status` names a different status. When the default status is also the ready status, each ticket can start.
- When the first call of the provider fails, for example because `lpm` is missing, the worker stops with exit code 1. When a later call for a ticket fails, the worker tries again after `poll_interval`.
- A session error, for example a model provider that is not available, returns the ticket and stops the worker with exit code 1.
- Ctrl+C saves the changes and returns the ticket. When the `stop` guardrails allowed the result before that, the worker commits it and completes the ticket. `ticket_timeout` obeys the same rule.
- A person can send a message to the agent, and finish, park or kill the worker from the [cockpit](cockpit.md).
- The agent can park its ticket only after a person asks for it. The tool `park_ticket` takes the handover note.
- When a ticket has saved work of an earlier attempt, the worker puts these files back before the agent starts. The agent gets the handover note and the names of the files with conflicts.
- `idle_timeout` stops the worker with exit code 0.
- `max_turns` and `max_cost` limit a worker. See [Limits](#limits).
- With `commit: false`, the worker stops after the first ticket with changes, so that a person can review them.
- `board` names the folder with the light-plan board. It has priority over the board of the session type. The provider and the agent use the same board. The [session](agent-sessions.md) document has the defaults.
- A route cannot change the board.
- The `lpm` commands of the agent, of the guardrails and of `setup` have the identity of the worker, in `LPM_USER`.
- The `setup` commands and the guardrails get the id of the ticket in `ASM_TICKET`. A session of a person does not have it.
- `route` changes session settings for tickets with matching metadata, for example `when: { type: bug }`. Each key in `set` replaces the full value, so `set: { opencode: ... }` must repeat the other OpenCode settings.

## Branch of a ticket

A provider can name a branch for a ticket. Several agents can then work on one branch in turn, for example one agent writes the failing tests and the next one makes them pass.

- The provider `asm provider lpm` names the branch `feature/<id>` for a feature and for all its tickets. Turn this on with `provider: { command: [asm, provider, lpm], options: { feature_branches: true } }`. A ticket outside a feature has no branch.
- The worker creates an absent branch from the local `main`. After the ticket, it goes back to its own branch, so that a different worktree can use the branch.
- Git permits a branch in only one worktree. While a different worktree uses it, the worker keeps the ticket and tries again after each `poll_interval`. After `idle_timeout`, it returns the ticket and stops with exit code 1.
- A ticket that fails leaves the branch as it was.
- With `commit: false`, a ticket with changes stays on its branch, so that a person can review them.
- A ticket without a branch stays on the branch of the worktree.

## Result of a ticket

A ticket closes only after its agent declares the result. An answer in the chat, for example a question, does not close it.

| The agent | Result |
| --- | --- |
| Calls `complete_ticket` with a report and its assumptions | The `stop` guardrails run. When they allow, the ticket closes with a comment |
| Calls `ask_for_help` with a reason | The `stop` guardrails do not run. `escalate` applies. With [`autonomy: auto`](autonomy.md), the ticket waits for a person |
| Stops without one of these calls | It gets a reminder, 3 times at most. Then `escalate` applies, and the comment has its last message |

- The comment contains the report, the assumptions, the commit and the conversation. When no file changed, it says so.
- When a `stop` guardrail blocks, the agent continues and must declare the result again.
- Only the main agent can declare the result. A sub-agent gets an error.
- The agent does not have the tool `question` of OpenCode, because nobody can answer.

## Conditions and actions of a ticket

A ticket on a light-plan board can have conditions, for example a file that must change or a command that must pass. It can also have actions: a prompt or a command that fires one time, for example when the ticket is in progress. Four ready-made guardrails use them. `asm` does not read them. It only runs the commands in the files `guardrail.yml`.

| Guardrail | Hook | Work |
| --- | --- | --- |
| `ticket-start` | `start` | Records the start of the work. Conditions such as "this file changes" compare with it. Each attempt has a new start |
| `ticket-actions` | `stop`, priority 5 | Fires the due actions with `lpm actions run`. The agent gets each prompt and the output of each command, and continues. Then all guardrails run again, because an action can change files |
| `ticket-done` | `stop`, priority 10 | Checks the conditions with `lpm task done`. When they pass, `lpm` closes the ticket. When one fails, the agent gets the report and continues |
| `review-done` | `stop`, priority 10 | Does the same for a feature in review, and merges its branch into the local `main`. See [Squad board](squad-board.md#merge-of-a-feature) |

- `developer`, `senior-developer`, `bug-fixer` and `software-architect` use the first three, and `technical-product-manager` too. `supervisor` uses `ticket-actions` and `review-done`.
- Because of the [priority](guardrails/session-options.md#priority), a ticket closes only after all other guardrails pass.
- The commands of the conditions run without an approval by a person. The provider approves them when it takes the ticket, and the two files approve them again with `lpm conditions approve`.
- The command of an action needs the approval of a person, because it can do more than a check, for example deploy. Without it, the command does not run, and the ticket goes to a person. A command that somebody adds with `lpm actions add` is approved on that computer.
- Use the mode `manual`, the default of `lpm`, for a prompt that the agent must get. `lpm` fires an action with the mode `auto` after the next change of any ticket. In a squad, a different agent can make this change and get the prompt.
- `lpm` runs the command of an action in the main checkout. `ticket-actions` gives it the folder of the agent in `ASM_WORKSPACE`.
- An action that failed does not fire again. The agent gets its output one time.
- The agent cannot run `lpm task done`, change conditions, or change and approve actions. The `permissions` of the session types deny it.
- `lpm` 0.1.16 or later has conditions. An earlier version closes the ticket without a check.
- Without the guardrail `ticket-done`, the provider closes the ticket after the commit. A condition that fails then stops the worker with exit code 1.
- Without a ticket or a board, the guardrails do nothing.
- A project that copied its session types earlier does not get these guardrails. Copy the four folders from `templates/.asm/guardrails`, and add the names to `guardrails`.

## Reviews

`lpm` offers a feature or an epic as a review when all its tickets are done. Only the worker of its assignee gets it, also with `include_unassigned: true`. When the assignee is a role, a worker whose agent covers the role gets it.

| The agent | Result |
| --- | --- |
| Calls `complete_ticket`, and adds no ticket | The feature is done |
| Adds a correction ticket to the feature, and calls `complete_ticket` | The feature stays open. The same agent gets the review again after the correction |
| Fails, or calls `ask_for_help` | `escalate` applies, but not for a request for help with `autonomy: auto`. The next agent gets a review, not a normal ticket |

In a [squad](squad-board.md#merge-of-a-feature), the approval of a feature merges its branch into the local `main`.

## Limits

Both settings are optional. Without them, the worker has no limit.

| Setting | Limit | When the worker reaches it |
| --- | --- | --- |
| `max_turns: 3` | How often agents can take one ticket or one review | The next turn starts no session. The ticket gets a comment and the flag `help`, also when `escalate` names an agent |
| `max_cost: 40` | The cost in US dollars of all sessions of one run of the worker | The worker takes no other ticket and stops with exit code 0 |

- A turn starts when an agent takes the ticket. All agents count together, so escalations and review rounds count too. A ticket that the worker returned after Ctrl+C or an error also used a turn.
- The count starts again when a person clears the flag. Return the ticket with `lpm move <id> --status ready`, or `--status to_review` for a review.
- The worker reads the cost between two tickets, so the last session can go above `max_cost`. `ticket_timeout` limits one session.
- The cost comes from the prices that OpenCode knows. When a session reports no cost, the worker prints a warning, because `max_cost` cannot limit it.
- With `max_turns`, a provider must return `turns` for each ticket. If it does not, the worker returns the ticket and stops with exit code 1.

## Escalation

`escalate` names the next owner. Give each worker a different target to build a chain, for example a junior agent, a senior agent and a person.

| Setting | Result on the light-plan board |
| --- | --- |
| `kind: agent` | Comment, new assignee, status `ready` |
| `kind: person` | Comment, new assignee, flag `help` |
| `support_ticket: true` | A new ticket for the target. The first ticket waits for it and stays with the worker. |
| No `escalate` | Comment and flag `help` |

## Code

- `src/application/worker.ts`, `Worker`: the loop and the result of each ticket.
- `src/application/ticket-declaration.ts`, `TicketDeclaration`: the declared result and the reminders. `src/entry/plugin.ts` adds the two tools.
- `src/infrastructure/repository.ts`, `Repository`: select a branch, commit, save and restore.
- `src/infrastructure/tickets/provider.ts`, `Provider`: the JSON contract with a provider command.
- `src/infrastructure/tickets/worker-file.ts`, `loadWorker`: the worker file.
- `src/infrastructure/tickets/lpm.ts`, `runLpmProvider`: the operations of a provider on a light-plan board.
- `src/infrastructure/tickets/feature-branches.ts`, `FeatureBranches`: the branch of an issue.
- `src/infrastructure/tickets/lpm-program.ts`, `Lpm`: starts the program `lpm`. No other class starts it.
- Tests: `test/worker.test.ts`, `test/worker-control.test.ts`, `test/feature-branch.test.ts`, `test/ticket-declaration.test.ts`, `test/lpm-provider.test.ts`, `test/without-lpm.test.ts`, `test/rename.test.ts`

## Rules

- A worker does not return a ticket because its branch is in use. Each return counts as a turn, and `max_turns` would give the ticket to a person.
- A worker whose process ends without a result keeps its branch, and the other workers wait. The next start of the agent, or a resume of its ticket in the cockpit, releases the branch.
- The declared result is not a guardrail, because a person can disable a guardrail. Then a question of the agent could close its ticket.
- A declared result does not prove that the work is good. A model can declare unfinished work. Use guardrails to check the work.
- The worker saves changes before it restores the folder. It does not use `git reset --hard` or `git clean`.
- The worker protects `.asm/`, except the [conversation index](conversations.md). Without this rule, the agent could change the checks of its own work.
- A push must be a deliberate decision. Thus only a rule that names `git push` allows it.
- The lpm provider does not flag a ticket for an agent, because `lpm` offers no flagged ticket.
- The limit `max_turns` goes to a person and not to the next agent, because an agent would only take another turn.
- A review goes only to its assignee, because a finished review approves the work of other agents.
- A ticket stays in progress when the worker process ends without a result. The next start of the agent saves the work and returns the ticket. Nothing does this before, because a person must see the crash.
- `ticket-done` closes the ticket before the commit. If the commit then fails, the ticket is done, and the worker stops with an error. A person must correct it.
- The provider and `ticket-start` fire no board action, because nobody would read its prompt. Actions on the status `done` with the mode `auto` run when `ticket-done` closes the ticket. The agent does not get their prompts, because its work is complete.
- `asm` does not read or check conditions. A different tool can use the same hooks and `ASM_TICKET`.
- Do not add `light-plan` to `package.json`. A person can use a different work queue, and `asm` must then work without `lpm`.

## Related

- [Agent sessions](agent-sessions.md): the session of each ticket.
- [Cockpit](cockpit.md): see and control a worker.
- [Guardrails](guardrails.md): the checks before the commit.
