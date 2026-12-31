---
name: asm-help-developer
description: >-
  Answers an agent of a squad that stopped and asked for help on a light-plan (lpm) board. Use when
  the title of your ticket starts with "Help with".
---

# Help a developer of the squad

A less capable agent stopped, and its ticket waits for your answer.

1. Read the ticket that the title names, its comments, and the branch in the comments.
2. Find the cause. You can run code and change files for an experiment.
   If the ticket needs a class or a dependency that the locked plan does not have, go to [Change the plan](#change-the-plan).
3. Write the solution in a comment on that ticket: `lpm comment <id> "<the cause, and what to change in which file>"`.
4. Restore each file that you changed. The other agent works in a different branch, so it does not get your changes.
5. Call `complete_ticket`. The ticket of the other agent can then continue.
6. If you cannot answer, call `ask_for_help`.

## Change the plan

`cdec check` fails for a class that the locked plan does not have. A new class needs a new design and an approval:

1. Create three tickets in the feature of the stopped ticket. Each one waits for the one before it:

   ```sh
   lpm new design "Add <the class> to the plan" --parent <feature>
   lpm new review "Approve the plan with <the class>" --parent <feature> --depends-on <the design>
   lpm new scaffold "Build <the class> without logic" --parent <feature> --depends-on <the review>
   ```

2. Write the body of each ticket, and add its conditions with the skill `asm-conditions`.
3. Connect the stopped ticket: `lpm link <stopped ticket> --depends-on <the scaffold>`.
4. Make the three tickets ready last: `lpm move <id> --status ready --assignee <member>`. The `design` and the `scaffold` are for the `Senior Developer`, and the `review` is for `supervisor`. For a critical change, the `review` is for the person. The skill `asm-assign-tickets` says what is critical.
5. Call `complete_ticket`.

Do not unlock the plan, and do not change `rules.yaml` to pass the check.
