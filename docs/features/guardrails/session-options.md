# Options in a session type

Each guardrail has one independent logic. The session type gives it the options, for example the folder of the tests or the command. One session can use the same guardrail more than one time.

## The two forms of an entry

```yaml
# .asm/session_types/developer.session.yml
guardrails:
  - typecheck                        # only a name
  - use: python-tests                # a built-in check, without a folder
    name: tests-api
    options: { args: api/tests }
  - use: python-tests                # the same check, with other options
    name: tests-jobs
    options: { args: jobs/tests }
  - use: tests                       # a guardrail of the project, with one different option
    options: { timeout: 900 }
```

| Key | Meaning |
| --- | --- |
| `use` | A folder in `.asm/guardrails`, or a [built-in check](../../guardrails.md). When both have the same name, the tool uses the folder |
| `name` | The name in the results, in `--guardrails-disable` and in the key `guardrails.disable` of a worker. The default is the value of `use`. It has only letters, digits, `-` and `_` |
| `options` | Each option replaces the same option of `guardrail.yml`. The other options of the file stay. An option with a group, such as `duplicates`, is replaced as a whole |
| `priority` | A whole number for the [order](#priority). It replaces the `priority` of `guardrail.yml` |

A flavor, an overrides file and a `route` of a worker accept the same two forms.

## Priority

```yaml
guardrails:
  - { use: publish, priority: 10 }   # runs only when tests and lint pass
  - tests
  - lint
```

- On each hook, the lowest number runs first. The default is 0. A number can be negative.
- Guardrails with the same number run in the order of the list, and all of them run. The agent gets all their reasons in one message.
- After a failure, guardrails with a higher number do not run. They run when the earlier ones pass. Until then, they keep their number of blocks.
- A priority compares only the guardrails of one hook. The key `on` in `guardrail.yml` selects the hook. A built-in check selects its hooks itself.
- `protected-files` always runs first and accepts no `priority`.

To see the hooks and the order, print the guardrails:

```text
$ asm session guardrails developer
tests    stop                All tests pass
lint     stop                The linter finds no error
publish  stop (priority 10)  Publishes the result
```

Write `priority` in `guardrail.yml` when the guardrail always needs the same place. `--guardrails-enable` and a worker file give only a name, so they use this value.

## Behavior

- Each entry has its own state, its own result and its own number of blocks.
- A guardrail in TypeScript gets the options in `context.options`.
- Two equal entries count one time, for example in the base and in a flavor. Two different entries with one name stop the start.
- An unknown option of a built-in check stops the start, and the message names the entry.
- `asm guardrails install` and `prune` also read the entries of all session types and flavors.

## Limits

- An entry has no keys `on`, `only_tools`, `max_blocks` and `dependencies`. Write them in `guardrail.yml`. A built-in check without a folder uses the defaults: `command` runs on `stop`, and `max_blocks` is 3.
- `--guardrails-enable` accepts only a name. It cannot give options.
- `asm guardrails install` and `prune` do not read the routes of workers. When only a route needs a package, `prune` can offer to delete it. The next start of that worker asks for it again.
