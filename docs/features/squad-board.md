# Squad board

A person creates a board on which commands control the steps of a squad. They check the tests, the changed files, the architecture and the documents, and they merge each approved feature into `main`.

## Behavior

- `asm lpm init` creates a light-plan board in the main checkout. It asks for the test command, and for the folders with the source code, the tests and the demos. Then it asks for the files that only a person can approve.
- It shows each command that the tickets run without a question, and asks one time to approve them. `--yes` accepts the suggestions and the approval. Without the approval, the project does not change.
- It stops when the project has a board. It never changes one.
- It also adds the guardrails `tests` and `approval-paths` with the answers.
- The board has the levels epic, feature and ticket. A ticket has one of ten types, for example `design`, `test` or `implementation`. [The design](../design/squad-board.md) explains each type.
- The board has 13 named conditions, for example `tests-fail`. The person or the agent who plans adds them to each ticket. `asm` does not report an absent one.
- Without `cdec` or `pmt`, the condition that uses it fails and names the program.
- The registry has the templates "Feature", "Feature without a design" and "Bug". Each one creates a feature and its tickets, and each ticket waits for the one before it. The tickets have their actions, but no conditions and no assignee.
- `asm lpm review <ticket>` opens the last commit of the feature in the worktree `review`, and starts `cdec ui` there. The agents can continue. It stops when this worktree has changes. An approval on the page of `cdec` does not close the ticket.

### Merge of a feature

When the reviewer approves a feature, these guardrails run in this order:

| Guardrail | Refuses when |
| --- | --- |
| `other-author` | The reviewer wrote a commit of the feature |
| `approval-paths` | No person approved the last change of a protected file. The message has the commands that create the ticket for the person |
| `review-done` | A condition of the feature fails, the merge has a conflict, or the main checkout cannot take the merge |

- `review-done` merges `feature/<id>` into the local `main`, in the main checkout, and closes the feature. It keeps uncommitted changes of a person in other files.
- After a conflict, `main` is as it was. The reviewer creates a correction ticket.
- A feature with a correction ticket stays open, and nothing goes into `main`.
- A feature without a branch closes without a merge.
- No agent pushes, and the project needs no remote.

## Code

- `src/entry/lpm-commands.ts`, `LpmCommands`: the two commands.
- `src/application/board-setup.ts`, `BoardSetup`: the questions, the board and its registry templates.
- `templates/board/squad.yml`: the board template.
- `src/infrastructure/tickets/feature-branches.ts`, `FeatureBranches`: the branch of a ticket.
- `templates/.asm/guardrails/`: `other-author`, `approval-paths` and `review-done`.
- Tests: `test/lpm-commands.test.ts`, `test/squad-board.test.ts`, `test/feature-merge.test.ts`, and `test/squad-flow.test.ts` for a full squad

## Rules

- Keep the names of `lpm` out of the worker. Only the provider, the guardrails and the classes in `Code` know them.
- Do not add `.cdec` to the protected files. Each lock of a plan changes it, so each feature would wait for a person.
- `tests-fail` must refuse exit codes from 126. They say that the test command did not run.
- Lock a plan with `--no-hook`. The hook changes `.claude`, which is a protected file.
- When you change a name in `conditions`, change the table of the skill `asm-conditions`. A test compares them.
- An approval names the last commit that changed a protected file. A later change thus needs a new approval.
- `lpm` lets each agent close a ticket of a person. Only the condition `human` prevents it, so add it to each `review` of a person.

## Related

- [Worker](worker.md#branch-of-a-ticket): how the agents share the branch of a feature.
- [Squads](squads.md): the agents that work on this board.
- [Skills for agents](agent-skills.md): how the agents plan and review.
