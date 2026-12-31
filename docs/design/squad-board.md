# Design: a board template for squads

Status: approved on 2026-12-30, and built. [Squad board](../features/squad-board.md) describes the present behaviour. This document keeps the reasons.

`asm` gets a board template for `lpm`. With it, commands control the steps of a squad, and not prose:

- Which tests must fail.
- Which files must stay the same.
- Which architecture the code must follow.
- When a branch goes into `main`.

The words **condition**, **action**, **board template** and **board role** have the meaning of the [glossary](../../GLOSSARY.md).

## What each tool holds

| Tool | Holds | Its check |
| --- | --- | --- |
| `lpm` | Who does what, in which order, and its state | The conditions of a ticket |
| `pmt` | The requirements, the decisions and the proof by tests | `pmt check` |
| `cdec` | The structure of the code, and the approved target | `cdec check` |
| `git` | The work: one branch for each feature | The merge into `main` |

The template needs all four tools. When one is absent, its condition fails and names the program to install. The project needs no remote.

## Levels of the board

| Level | Relation to `pmt` | Ends when |
| --- | --- | --- |
| `epic` | Names one capability. A capability can have several epics over time | The human reviews and closes it |
| `feature` | Names one feature, change request or bug | The reviewer approves it, and `asm` merges its branch |
| Ticket | Names requirements, for example `cart/FR-001` | Its conditions pass |

A feature does not copy the text of its requirements. There is no level above the epic or below the ticket.

## Types of ticket

| Type | Work | Board role |
| --- | --- | --- |
| `review` | Approves the result of a different ticket | Human, Supervisor or Senior Developer |
| `design` | Writes a `cdec` proposal. Changes no source code | Senior Developer |
| `scaffold` | Locks the approved plan. Builds its classes and signatures, without logic | Senior Developer |
| `test` | Writes the failing tests | Senior Developer |
| `implementation` | Makes these tests pass | Developer |
| `refactor` | Changes the structure, and keeps the behaviour | Developer or Senior Developer |
| `bug` | Proves the cause, and corrects it with a test | Troubleshooter |
| `demo` | Shows how finished code works, with an example that runs | Developer |
| `documentation` | Completes the documents of the product, and releases the feature in `pmt` | Product Manager |
| `research` | Answers one question | Any |

Each type has its own text layout:

| Type | Sections |
| --- | --- |
| `review` | What to decide, where to look, the result |
| `design` | The problem, the constraints, the options, the proposal |
| `scaffold` | The plan to lock, the classes to build |
| `test` | The requirements, the cases with their expected values, the reason why each case must fail now |
| `implementation` | The test ticket, the limits of the work |
| `refactor` | The present problem, the target, the behaviour that stays |
| `bug` | What the user sees, how to repeat it, the correct behaviour, the affected features of `pmt` |
| `demo` | What it shows, the command that starts it |
| `documentation` | The documents to complete, the questions of a reader |
| `research` | The question, the method, the answer |

## The flow of a feature

The Product Manager plans with the human in a conversation. It writes the feature in `pmt`, and creates the tickets from a registry template.

| Step | Ticket | Assignee | When |
| --- | --- | --- | --- |
| 1 | `review` of the requirements | Human | Always |
| 2 | `design` | Senior Developer | If classes or dependencies change |
| 3 | `review` of the design | Supervisor, or the human for a critical change | After step 2 |
| 4 | `scaffold` | Senior Developer | After step 3 |
| 5 | `test` | Senior Developer | Always |
| 6 | `implementation` | Developer | Always |
| 7 | `refactor` | Developer or Senior Developer | Optional |
| 8 | `demo` | Developer | Optional |
| 9 | `documentation` | Product Manager | Always, the last ticket |
| 10 | Review of the feature | Supervisor | Always. `lpm` offers it when all tickets are done |

Steps 5 and 6 repeat for each small part of the feature. Each ticket depends on the one before it, because all of them use one branch.

### Other flows

- **A bug during a feature** is a ticket of that feature.
- **A bug after the merge** gets a small feature in the epic "Maintenance", with one `bug` ticket and one `documentation` ticket. It needs no review of requirements. The document of the bug in `pmt` must name the affected feature, and `pmt check` refuses a bug with the status `fixed` without one.
- **The plan needs a new class.** The developer asks for help. The Senior Developer creates a `design`, a `review` and a `scaffold`, and the open ticket then depends on the `scaffold`.

## Approvals

An approval is a `review` ticket. The next tickets depend on it, so `lpm` offers them only after somebody closes it.

| Decision | Assignee |
| --- | --- |
| Requirements of a feature | Human |
| Normal design | Supervisor |
| Critical design | Human |
| Result of a `research`, or a design that the Supervisor wrote | Senior Developer |
| Normal feature | Supervisor, or a Senior Developer who has no commit in it |
| Feature that changes an approval path | Human first, then the Supervisor |
| End of an epic | Human |

- **To refuse,** the approver sets the decision `rejected` and closes the ticket. Then the approver creates a new `design` and `review`, and connects the waiting tickets to the new `review`.
- **A change is critical** when the planner marks it, or when it changes an approval path. An approval path is a file pattern of the project. The first ones are `.asm/**` and `.claude/**`. The files of `cdec` cannot be on the list, because each lock changes them.
- **Known limit:** the queue does not offer a ticket of the human to an agent, but `lpm` does not refuse an agent that closes it. The design finds mistakes. It is not a sandbox.

## Conditions

The planner adds the conditions of each ticket. `asm` does not check that they are complete.

The board template defines these named conditions. `asm lpm init` writes the folders and the test command of the project into them.

| Name | Passes when |
| --- | --- |
| `source-changed`, `source-unchanged` | A source file changed, or none did |
| `tests-changed`, `tests-unchanged` | A test file changed, or none did |
| `documents-changed` | A document of the product changed |
| `proposal-changed` | A proposal of `cdec` changed |
| `demo-changed` | A file of the demo folder changed |
| `tests-pass`, `tests-fail` | The test command ends with exit code 0, or with a different one |
| `architecture` | `cdec check` passes |
| `plan-locked` | The rules of `cdec` contain the locked plan |
| `product` | `pmt check` passes |

| Ticket | Named conditions | Also |
| --- | --- | --- |
| `review` | None | |
| `design` | `proposal-changed`, `source-unchanged` | |
| `scaffold` | `plan-locked`, `architecture`, `tests-pass` | |
| `test` | `tests-changed`, `source-unchanged`, `tests-fail`, `product` | |
| `implementation` | `source-changed`, `tests-unchanged`, `tests-pass`, `architecture` | |
| `refactor` | `tests-unchanged`, `tests-pass`, `architecture` | |
| `bug` | `tests-changed`, `tests-pass`, `architecture`, `product` | |
| `documentation` | `documents-changed`, `source-unchanged`, `product` | The feature has the status `released` |
| `demo` | `demo-changed`, `source-unchanged` | The command of the demo passes |
| `research` | `source-unchanged` | The report changed |
| Feature | `tests-pass`, `architecture`, `product` | |

**Known limit:** `tests-fail` also passes for a test with a mistake, for example a wrong import. The Senior Developer must read why each test fails. The `test` layout asks for this reason.

## Actions

An action fires one time, after the other checks of its ticket pass and before the ticket closes.

| Ticket | Kind | Work |
| --- | --- | --- |
| `design` | Prompt | Name the constraints, and the options that you refused |
| `test`, `bug` | Prompt | Explain each new test with `pmt test new`, compare it with the code, then accept it |
| `implementation` | Prompt | Link the new code to its feature with `pmt link` |
| `documentation` | Command | `cdec snapshot take`, which records the structure and ends the locked plan |

The command must run in the worktree of the agent. `lpm` 0.1.16 runs it in the main checkout. The guardrail `ticket-actions` thus gives it the folder in `ASM_WORKSPACE`.

## The plan of the architecture

1. The `design` ticket saves a proposal in the branch of the feature.
2. The approver opens it with `asm lpm review <ticket>`.
3. The `scaffold` ticket locks it with `cdec plan lock`. Now `cdec check` fails until the code has each class of the plan. It also fails for a class that the plan does not have.
4. The lock stays for all other tickets of the feature. Nobody takes a snapshot before the last ticket, because a snapshot ends the lock.
5. The `documentation` ticket takes the snapshot.

Each lock changes `rules.yaml` and `reference.xmi`. Features with a `design` thus run one after the other. Features without one can run in parallel.

## Branches, commits and the merge

- **One branch for each feature,** `feature/<id>`. The first ticket creates it from the local `main`. Each ticket starts from its last commit.
- **One commit for each ticket.** The agent can commit as often as it wants. The worker joins these commits after the checks pass, as it does now.
- **The author of a commit is the agent.** The merge can then refuse a reviewer who wrote a commit of the feature.
- **No agent pushes.** When there is a remote, the human pulls before a run and pushes after it.

When the reviewer approves a feature, a guardrail does these steps:

1. It checks the conditions of the feature.
2. It checks that the reviewer wrote no commit of the feature.
3. It checks that a human approved each change of an approval path.
4. It merges the branch into `main`, in the main checkout. Git permits `main` in only one worktree.
5. It closes the feature.

| Problem | Result |
| --- | --- |
| A condition fails | The reviewer creates a correction ticket |
| A conflict | The guardrail stops the merge. The reviewer creates a correction ticket |
| The main checkout has uncommitted changes in the same files | The reviewer asks the human for help |
| An approval path changed without an approval | The reviewer creates a `review` for the human |

**Consequence:** the files of the main checkout change while a squad works.

## New commands

| Command | Work |
| --- | --- |
| `asm lpm init` | Creates the board from the template. Asks for the test command, the folders and the approval paths. Adds the registry templates "Feature", "Feature without a design" and "Bug". Shows each command of an action, and asks one time to approve them. It stops when the project has a board |
| `asm lpm review <ticket>` | Opens the branch of the feature in the worktree `review`, and starts `cdec ui` there |

`lpm board update` knows only the templates of `lpm`. A later version of this template thus does not change an existing board.

## The squad

`asm squad new` adds these agents:

| Agent | Session type | Change |
| --- | --- | --- |
| Developers | `developer` | Starts from the branch of the feature |
| `senior-developer` | `senior-developer` | For a `test` ticket, the guardrail `tests` is off |
| `troubleshooter` | `bug-fixer` | New in the squad |
| `product-manager` | `technical-product-manager` | New in the squad. Gets the guardrails of a ticket |
| `supervisor` | `supervisor` | Works from the local `main`. Approves, and does not merge itself |

New squads get the new files. A project with a squad keeps its copies.

## Changes in the code of `asm`

| Part | Today | Change | Why there |
| --- | --- | --- | --- |
| `Ticket` in `src/domain/ticket.ts` | No branch | An optional `branch` | A provider for a different queue can use it too |
| `Board` in `src/infrastructure/tickets/lpm.ts` | Returns the ticket | Also returns the branch of its feature. An option turns this on | Only the provider knows the parent of a ticket |
| `Repository` in `src/infrastructure/repository.ts` | Commits on the present branch | Enters a branch before a ticket and leaves it after | Git permits a branch in only one worktree |
| `runWorker` in `src/application/worker.ts` | Denies `git commit` | Permits it, and uses the branch | The worker already joins commits |
| `ProjectSetup` in `src/application/project-setup.ts` | Adds developers, a senior and a supervisor | Adds the two new agents | |
| `src/entry/cli.ts` | No group `lpm` | The two new commands | |
| `templates/.asm` | Uses `origin` | Uses the local `main`. `review-done` does the merge | A guardrail keeps the names of `lpm` out of the code |

The four rules of `.cdec/main/rules.yaml` apply to the direction of the references between the layers. Each change stays in its layer and adds no new direction. `cdec check` has no violation today.

The first task is a `cdec` proposal with the classes and the public methods. No code changes before its approval.

**Refused option:** `setup` commands could select the branch without a change in the worker. But no command runs after the commit, so an idle agent would keep the branch, and Git would refuse it to the next agent.

## Changes in other tools

| Tool | Change | Without it |
| --- | --- | --- |
| `lpm` | The command of an action can run in the worktree. A proposal exists | The command must change to the folder in `ASM_WORKSPACE` itself |
| `pmt` | Find the board through `LPM_BOARD_PATH` | In a worktree, `pmt check` prints "tickets not checked" and does not find a wrong ticket |

## What was tested

These tests used temporary projects, `lpm` 0.1.16 and the installed `cdec` and `pmt`, on 2026-12-30:

- `lpm init --template <file>` accepts a draft with these types and named conditions.
- A `test` ticket closes while its tests fail. An `implementation` ticket that changes a test does not close.
- A registry template creates the tickets with their dependencies and actions. It cannot hold conditions or an assignee.
- A `review` ticket of the human stops the next ticket, and its close releases that ticket.
- `cdec plan lock` finds an absent class and an additional class. A snapshot ends the lock.
- `pmt check` accepts a requirement without a test during the work. `pmt feature release` refuses it.
- A merge in the main checkout works with uncommitted changes in other files, and stops with changes in the same files.

These tests used no real model and no full squad. `test/squad-flow.test.ts` now runs a full squad with a scripted model.

## Open points

These are assumptions. Tell us if one is wrong.

1. **An approval of the human for an approval path.** The proposal of the classes has an answer. The `review` gets the condition `test -z "$ASM_TICKET"`, which fails in the session of a worker. Its title contains the last commit that changed these files, so an old approval does not count.
2. **Two agents take tickets of one feature at the same time,** because the planner forgot a dependency. The proposal of the classes changes this: the second worker keeps its ticket and waits for the branch. Each return would count as a turn, and `max_turns` would give the ticket to a person.
3. **The epic "Maintenance"** names no capability, because its bugs can belong to several.
4. **User guides** are the work of the Product Manager, in the `documentation` ticket.
