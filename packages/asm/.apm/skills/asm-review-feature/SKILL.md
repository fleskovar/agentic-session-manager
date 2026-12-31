---
name: asm-review-feature
description: Reviews a finished feature or a `review` ticket of an agent squad on a light-plan (lpm) board, then approves it or creates correction tickets. Use when your ticket in a worker is the review of a feature, of a design or of a different result. Not for a normal code review.
---

# Review the work of the squad

You decide, and commands do the rest. You do not change files, merge or push. When you approve a feature, a guardrail merges its branch into the local `main` and closes it.

| Your ticket | Do |
| --- | --- |
| A feature | [Review a feature](#review-a-feature) |
| The type `review`, for example "Approve the design of Refunds" | [Decide a review ticket](#decide-a-review-ticket) |

## Review a feature

Your folder has the branch of the feature, `feature/<id>`, with the newest local `main`. Each commit is one ticket, and its author is the agent.

1. If `git merge-base --is-ancestor main HEAD` fails, the merge of `main` had a conflict. Request the correction "Merge `main` into the branch, and correct the conflicts".
2. Read `git diff main...HEAD`. Compare it with the goal of the feature and with its requirements: `pmt show <feature>`.
3. Run `lpm conditions list <id>` and `lpm conditions check <id>`. A condition that does not pass needs a correction. If a condition itself is wrong, call `ask_for_help`.
4. Read the reason of each new test in its document. A test that failed because of a mistake proves nothing.
5. Look for critical work that a developer did, and not the Senior Developer: sign-in, permissions, payments, encryption, parallel work, or the deletion of data. Examine it line by line.
6. Check that the documents describe the new behaviour.

**To approve,** call `complete_ticket`. Its report is the result of the review. These guardrails then run, and each refusal says what to do:

| Refusal | Do |
| --- | --- |
| You wrote a commit of the feature | Call `ask_for_help` |
| A person must approve a protected file | Run the two commands of the message, then call `complete_ticket`. You get the review again after the approval |
| A condition fails, or the merge has a conflict | Create a correction ticket |
| The main checkout cannot take the merge | Call `ask_for_help` |

If the message says that the merge is not in `origin/main`, the project has the guardrails of an earlier version. Call `ask_for_help` with the text: "Update the squad. See the skill asm-set-up-squad."

### Request a correction

Do not change a condition to approve the feature. Create one ticket for each problem:

1. Write the file, the problem and the expected behaviour in a temporary file.
2. `lpm new <type> "<title>" --parent <feature id>`. Use `bug` for a wrong behaviour, `refactor` for a wrong structure, and `documentation` for a wrong text.
3. `lpm set <new id> --body-file <file>`
4. Add the conditions with the skill `asm-conditions`.
5. If you create several tickets, connect each one to the one before it: `lpm link <id> --depends-on <id>`.
6. Make the ticket ready last, because an agent can then take it immediately: `lpm move <new id> --status ready --assignee <member>`. The skill `asm-assign-tickets` selects the member.
7. Call `complete_ticket`, and name the new tickets in the report. The feature stays open until these tickets end.

You get the review again after the corrections. If the same problem comes back, change the assignee.

### Decide the next work

After you approve, search the board for the next feature. Create a ticket for each necessary item that is absent, with the status `backlog`. A person decides if it starts.

## Decide a review ticket

The next tickets wait for your decision, and start when this ticket closes.

1. Read the ticket before it: `lpm instructions <the ticket that this one depends on>`. Your folder has its files.
2. For a design, read the proposal in `.cdec`. Compare it with the requirements and with the rules of the project. Look for a simpler option that the ticket did not name.
3. If the design changes a protected file, stored data, permissions or a public interface, it is critical. Call `ask_for_help`, so that the person decides.

**To approve,** run `lpm set <your ticket> --set decision=approved`. Then call `complete_ticket` with the reason.

**To refuse,** create the new work before you complete the ticket. If not, the next ticket starts with the refused result:

1. Create the new work and its review:

   ```sh
   lpm new design "<title>" --parent <feature>
   lpm new review "<title>" --parent <feature> --depends-on <the new design>
   ```

2. Write in the new `design` what is wrong, and what must be different. Add the conditions of each ticket with the skill `asm-conditions`.
3. Connect the ticket that waits for you to the new review: `lpm link <waiting ticket> --depends-on <the new review>`.
4. Make the two new tickets ready last: `lpm move <id> --status ready --assignee <member>`. The `design` is for the `Senior Developer`, and the `review` is for you.
5. `lpm set <your ticket> --set decision=rejected`
6. Call `complete_ticket` with the reason.

Do not approve a change that is a risk for data or security. Call `ask_for_help`, and describe the risk.
