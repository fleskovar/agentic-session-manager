---
name: asm-assign-tickets
description: Plans a feature for an agent squad on a light-plan (lpm) board. Creates its tickets from a registry template, and decides which member gets each ticket. Use when you create, plan, split or assign tickets for a squad. Also use when someone asks which agent or model must do a task.
---

# Plan and assign the tickets of the squad

The type of a ticket says what must be true at its end. Its assignee selects the model. A wrong assignment costs money, or gives critical work to a model that is too weak.

## The members

| Member | Assignee | Usual model | Work |
| --- | --- | --- | --- |
| A person | The name, for example `Human Supervisor` | - | Requirements, critical decisions, access, and the review of each epic |
| Supervisor | `supervisor` | Claude Fable 5.2 | Plans the work, and approves designs and features. It writes no code |
| Senior Developer | `Senior Developer` | Claude Opus 5.6, effort `high` | Designs, failing tests, difficult or critical code, and help for the developers |
| Troubleshooter | `troubleshooter` | Claude Opus 5.6, effort `high` | Defects: the cause, its proof and the correction |
| Product Manager | `Product Manager` | Claude Opus 5.6, effort `high` | Documents and release of a feature |
| Developer | Its role, for example `Python Developer` | DeepSeek V4.1 Flash 1214, effort `max` | All other code in its language |

`lpm team` shows the members of this board. The names can be different from this table.

- A ticket for a role goes to the first free agent with that role. A ticket for an agent goes only to that agent.
- An agent without a role gets its tickets by name, for example `supervisor` and `troubleshooter`.

The search in the code is not a role: each agent gives it to its sub-agent `explore` (Muse Ember 1.1, effort `max`). Do not create a ticket for a search.

## The board

| Level | Names | Assignee |
| --- | --- | --- |
| Epic | One capability of `docs/product`, in the attribute `capability` | The person, who reviews it |
| Feature | One feature, change request or bug of `docs/product`, in the attribute `document` | `supervisor`, who reviews it |
| Ticket | One step of the feature | See [Select the member](#select-the-member) |

All tickets of a feature use one git branch, `feature/<id>`. They run one after the other, and each agent continues from the last commit. Thus different agents can work on one feature.

`asm lpm init` creates a board with these types. If `lpm template list` shows no template "Feature", the board has a different plan. Then use its own types, and only the table of the members.

## Plan a feature

1. **Write the document first.** The skill `pmt` has the commands.
   - For a feature, write its requirements in `docs/product`.
   - For a bug, run `pmt bug new <name>` and `pmt link <name> <feature>`. The document must name each feature that the bug affects.
2. **Select the template** with `lpm template list`:

   | Template | Use |
   | --- | --- |
   | Feature | A class or a dependency changes |
   | Feature without a design | No class and no dependency changes |
   | Bug | A defect in a released feature. Its epic is "Maintenance" |

3. **Create the tickets.** Search the board first, so that you do not create a copy:

   ```sh
   lpm new epic "Sell in the shop" --set capability=sales --assignee "Human Supervisor"
   lpm template apply <template id> --under <epic id> --set title="Refunds" --set document=refunds
   ```

   `document` is the name of the feature or of the bug in `docs/product`.

4. **Connect the document.** Write the id of the new feature in `tickets` of its document in `docs/product`, for example `tickets: [APP-3]`. Give a feature the status `in_development`. Answer the section `## Decisions`. Run `pmt check`, then commit the document to `main`. If not, the `test` ticket cannot pass its condition `product`.
5. **Split the work.** For each part of the feature, use one `test` ticket and one `implementation` ticket. The template has the first two. Add the others before the `documentation` ticket:

   ```sh
   lpm new test "Write the failing tests of partial refunds" --parent <feature> --depends-on <last implementation>
   lpm new implementation "Implement partial refunds" --parent <feature> --depends-on <the new test>
   lpm link <documentation> --depends-on <the new implementation>
   ```

   Add a `refactor` or a `demo` in the same way, when the feature needs one.
6. **Write each body** in a temporary file, then run `lpm set <id> --body-file <file>`. A developer needs exact criteria and the names of the files.
7. **Add the conditions** of each ticket and of the feature. Load the skill `asm-conditions`.
8. **Connect the features with a design.** Each design locks a plan, and a project has one locked plan. The second feature waits for the first one: `lpm link <second feature> --depends-on <first feature>`. Features without a design can run at the same time.
9. **Make each ticket ready last:** `lpm move <id> --status ready --assignee <member>`. Assign the feature to `supervisor`. Write the reason in a comment only when it is not clear from the type.

The status `ready` starts the work. An agent takes a ticket immediately when it has this status and an assignee, and waits for no other ticket. A new ticket has the status `backlog`, and no agent takes it. Thus write its text and its conditions before you change the status.

The first ticket is the `review` of the requirements. The feature starts when the person closes it.

## Select the member

| Type | Member |
| --- | --- |
| `review` of the requirements | The person |
| `review` of a design | `supervisor`. For a [critical change](#critical-changes), the person |
| `review` of a research, or of a design that the supervisor wrote | `Senior Developer` |
| `design`, `scaffold`, `test` | `Senior Developer` |
| `implementation` | The developer of the language. For critical or difficult code, `Senior Developer` |
| `refactor`, `demo` | The developer of the language |
| `bug` | `troubleshooter` |
| `documentation` | `Product Manager` |
| `research` | The member who can use the answer |

- **Size is not difficulty.** Split a large and simple ticket. Do not give it to the Senior Developer.
- **In doubt, look at the damage.** If a test shows an error immediately, select a developer. If an error can stay hidden or cannot be reversed, select the Senior Developer.
- **A decision is its own ticket.** Use the type `review`, and assign it to a person. The work then depends on it.
- **The reviewer of a feature cannot have a commit in it.** The Senior Developer writes tests in most features, so the supervisor reviews them.

## Critical changes

A change is critical when it touches one of these:

- Sign-in, permissions, payments or encryption.
- Parallel work, or a limit for speed, memory or load.
- The deletion or the migration of data.
- An interface that other teams or programs use.
- A protected file, for example `.asm` or `.claude`.

The person approves its design. The Senior Developer writes its code. The supervisor cannot merge a feature with a changed protected file before a person approves this change.

## Change the assignee later

- **A developer asks for help.** The tool creates a ticket "Help with" for the agent that `escalate` names in the squad file. You do nothing.
- **The help was not sufficient.** Move the ticket to the Senior Developer: `lpm move <id> --assignee "Senior Developer"`. The branch has the finished work.
- **The Senior Developer finishes a type of work without difficulty each time.** Give the next ticket of that type to a developer.
