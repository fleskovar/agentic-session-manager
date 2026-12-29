---
name: asm-conditions
description: Writes the conditions of a ticket on a light-plan (lpm) board, which `asm` checks before the ticket closes. A condition is a file that must change, a file that must stay the same, or a command that must pass. Use when you create or plan tickets on a board, before a ticket gets the status `ready`. Also use when you review the conditions of a feature.
---

# Write the conditions of a ticket

A condition proves the result of one ticket. In a worker, the ticket closes only when all its conditions pass. When one fails, the agent gets the report and continues to work.

Nobody approves the command of a condition before it runs. A person reads the board later. Thus this person must understand each condition from its title and its command, without a look at a script.

## Add conditions to a ticket

1. Name the result that this ticket adds, for example "the guide describes refunds". If only a person can judge it, write it as an acceptance criterion, and add no condition.
2. Select one to three conditions from the [table](#select-the-conditions).
3. If a condition needs a command, use a [named command](#use-the-named-commands-first) of the board.
4. Add each condition with a title that states the result. This example uses the ticket `APP-7`:

   ```sh
   lpm conditions add APP-7 guide --title "The guide describes refunds" --changed docs/refunds.md
   lpm conditions add APP-7 new-test --title "A test covers refunds" --changed "test/**"
   lpm conditions add APP-7 contract --title "The public interface stays the same" --unchanged api/openapi.yml
   lpm conditions add APP-7 journey --use end-to-end
   ```

5. Write the same results in the acceptance criteria of the ticket. The developer reads them there first.
6. Run each command in the project one time. It must end by itself, without an input.
7. Run `lpm conditions list <id>`, and read it as a person who does not know the ticket.
8. Move the ticket to `ready`. After the work starts, do not change its conditions.

If `lpm` does not know the command `conditions`, its version is older than 0.1.16. Then write the results only as acceptance criteria, and tell the person.

## Select the conditions

| Ticket | Condition | Option |
| --- | --- | --- |
| New behaviour | A test file changes | `--changed "test/**"` |
| Defect | The test file of that part changes | `--changed "test/refund/**"` |
| Refactor | The present tests stay the same | `--unchanged "test/**"` |
| Document | The page changes | `--changed docs/refunds.md` |
| Research or decision | The report exists | `--changed "docs/adr/**"` |
| Migration of data | The released migrations stay the same, and a new one exists | `--unchanged` with their names, and `--changed "migrations/**"` |
| Update of a package | The lock file changes | `--changed package-lock.json` |
| Feature | The end-to-end tests pass | `--use end-to-end` |

- **Do not add "all tests pass".** The guardrail `tests` runs the tests and the checks of the project for each ticket.
- **Name the smallest pattern.** `docs/refunds.md` proves more than `docs/**`.
- **Use the folders of this project.** The patterns in the table are examples. Each one starts at the project folder.
- **Name only files that git tracks.** A file that git ignores never counts as a change.
- **For a feature, use a command and not `--changed`.** A feature keeps its first start, so files that other features changed also count.

## Use the named commands first

The key `conditions` in `.lpm/config.yml` holds the commands of the team. Each one has a name and a title:

```yaml
conditions:
  end-to-end:
    title: The end-to-end tests pass
    kind: command
    run: npm run test:e2e
  docs-build:
    title: The documentation has no broken link
    kind: command
    run: npm run docs:check
```

1. Read this key, and select a command with `--use <name>`.
2. If no command fits, find a file that proves the result.
3. If a file is not sufficient, propose a new named command to the person. Show its name, title and command. The person adds it, because the team shares this file.
4. If nobody can answer, use a direct command: `--title "<result>" --run "<command>"`. Name this command in a comment on the ticket.

A good command is one short call of a tool or of a script with a clear name, for example `npm run docs:check`. It has no pipe, no loop and no inline script. If the check needs more, make a ticket for a script in the project first.

## Give the agent a prompt at the correct time

An action is a step that must follow a change on the board. A prompt with the trigger `in_progress` reaches the agent when its other checks pass, before the ticket closes:

```sh
lpm actions add APP-7 changelog --status in_progress --prompt "Add one line about refunds to CHANGELOG.md."
```

- Use an action only for a step that the agent can forget. For a result, use a condition.
- Use a prompt and not a command. The command of an action needs the approval of a person, and without it the ticket goes to that person.
