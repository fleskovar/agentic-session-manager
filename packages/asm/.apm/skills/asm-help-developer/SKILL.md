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
3. Write the solution in a comment on that ticket: `lpm comment <id> "<the cause, and what to change in which file>"`.
4. Restore each file that you changed. The other agent works in a different branch, so it does not get your changes.
5. Call `complete_ticket`. The ticket of the other agent can then continue.
6. If you cannot answer, call `ask_for_help`.
