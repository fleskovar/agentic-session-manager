---
name: asm-conditions
description: Writes the conditions of a ticket on a light-plan (lpm) board, which `asm` checks before the ticket closes. A condition is a file that must change, a file that must stay the same, or a command that must pass. Use when you create or plan tickets on a board, before a ticket gets the status `ready`. Also use when you review the conditions of a feature.
---

# Write the conditions of a ticket

A condition proves the result of one ticket. In a worker, the ticket closes only when all its conditions pass. When one fails, the agent gets the report and continues to work.

Nobody approves the command of a condition before it runs. A person reads the board later. Thus this person must understand each condition from its title and its command, without a look at a script.

## Add conditions to a ticket

1. Read the key `conditions` in `.lpm/config.yml`. It holds the named commands and file patterns of the board.
2. Add each condition that the [table](#select-the-conditions) gives for the type of the ticket. This example has the ticket `APP-7` of the type `implementation`:

   ```sh
   lpm conditions add APP-7 source --use source-changed
   lpm conditions add APP-7 same-tests --use tests-unchanged
   lpm conditions add APP-7 tests --use tests-pass
   lpm conditions add APP-7 architecture --use architecture
   ```

3. If the ticket has a result that no named condition proves, [write one condition more](#write-a-condition-of-your-own).
4. Run `lpm conditions list <id>`, and read it as a person who does not know the ticket.
5. Make the ticket ready after its conditions exist, and not before: `lpm move <id> --status ready --assignee <member>`. After the work starts, do not change its conditions.

If `lpm` does not know the command `conditions`, its version is older than 0.1.16. Then write the results only as acceptance criteria, and tell the person.

## Select the conditions

`asm lpm init` creates a board with these named conditions. Add them with `--use <name>`. Nobody adds them for you, and no tool reports a condition that is absent.

| Type | Named conditions | Also |
| --- | --- | --- |
| `review` of a person | `human` | |
| `review` of an agent | None | |
| `design` | `proposal-changed`, `source-unchanged` | |
| `scaffold` | `plan-locked`, `architecture`, `tests-pass` | |
| `test` | `tests-changed`, `source-unchanged`, `tests-fail`, `product` | |
| `implementation` | `source-changed`, `tests-unchanged`, `tests-pass`, `architecture` | |
| `refactor` | `tests-unchanged`, `tests-pass`, `architecture` | |
| `bug` | `tests-changed`, `tests-pass`, `architecture`, `product` | |
| `demo` | `demo-changed`, `source-unchanged` | The command of the demo passes |
| `documentation` | `documents-changed`, `source-unchanged`, `product` | The feature has the status `released` |
| `research` | `source-unchanged` | The report changes |
| `feature` | `tests-pass`, `architecture`, `product` | |

These two examples add the conditions of the last column:

```sh
lpm conditions add APP-7 released --title "The feature refunds is released" --run "grep -q '^status: released' docs/product/sales/refunds.feature.md"
lpm conditions add APP-7 report --title "The report exists" --changed "docs/research/**"
```

- **`tests-fail` also passes for a test with a mistake**, for example a wrong import. The ticket thus asks why each new test fails now.
- **During the lock of a plan, `architecture` fails for each class that the plan does not have.** This is correct. The developer then asks for help.
- **For a feature, use commands and not files.** A feature keeps its first start, so files that other features changed also count.

## Write a condition of your own

Use this for a result that the table does not have, or for a board without these names.

| Result | Option |
| --- | --- |
| One document changes | `--changed docs/refunds.md` |
| The test file of one part changes | `--changed "test/refund/**"` |
| The public interface stays the same | `--unchanged api/openapi.yml` |
| The released migrations stay the same, and a new one exists | `--unchanged` with their names, and `--changed "migrations/**"` |
| A package changes | `--changed package-lock.json` |
| A command passes | `--run "<command>"` |

1. Give the condition a title that states the result.
2. Name the smallest pattern. `docs/refunds.md` proves more than `docs/**`.
3. Name only files that git tracks. A file that git ignores never counts as a change.
4. Run a command in the project one time. It must end by itself, without an input.
5. Write the result in the ticket too. The agent reads it there first.

If several tickets need the command, propose a named command to the person. Show its name, title and command. The person adds it, because the team shares this file:

```yaml
conditions:
  end-to-end:
    title: The end-to-end tests pass
    kind: command
    run: npm run test:e2e
```

Then use its name:

```sh
lpm conditions add APP-7 journey --use end-to-end
```

A good command is one short call of a tool or of a script with a clear name, for example `npm run docs:check`. It has no pipe, no loop and no inline script. If the check needs more, make a ticket for a script in the project first.

If only a person can judge a result, write it as an acceptance criterion, and add no condition.

## Give the agent a prompt at the correct time

An action is a step that must follow a change on the board. A prompt with the trigger `in_progress` reaches the agent when its other checks pass, before the ticket closes:

```sh
lpm actions add APP-7 changelog --status in_progress --prompt "Add one line about refunds to CHANGELOG.md."
```

- The tickets of a registry template have their actions already. Do not add them again.
- Use an action only for a step that the agent can forget. For a result, use a condition.
- Use a prompt and not a command. The command of an action needs the approval of a person, and without it the ticket goes to that person.
