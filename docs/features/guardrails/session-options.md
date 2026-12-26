# Options in a session type

Each guardrail has one independent logic. The session type gives it the options, for example the folder of the tests or the command. One session can use the same guardrail more than one time.

## The two forms of an entry

```yaml
# .agent_sessions/session_types/developer.session.yml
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
| `use` | A folder in `.agent_sessions/guardrails`, or a [built-in check](../../guardrails.md). When both have the same name, the tool uses the folder |
| `name` | The name in the results, in `--guardrails-disable` and in the key `guardrails.disable` of a worker. The default is the value of `use`. It has only letters, digits, `-` and `_` |
| `options` | Each option replaces the same option of `guardrail.yml`. The other options of the file stay. An option with a group, such as `duplicates`, is replaced as a whole |

A flavor, an overrides file and a `route` of a worker accept the same two forms.

## Behavior

- Each entry has its own state, its own result and its own number of blocks.
- A guardrail in TypeScript gets the options in `context.options`.
- Two equal entries count one time, for example in the base and in a flavor. Two different entries with one name stop the start.
- An unknown option of a built-in check stops the start, and the message names the entry.
- `agent guardrails install` and `prune` also read the entries of all session types and flavors.

## Limits

- An entry has no keys `on`, `only_tools`, `max_blocks` and `dependencies`. Write them in `guardrail.yml`. A built-in check without a folder uses the defaults: `command` runs on `stop`, and `max_blocks` is 3.
- `--guardrails-enable` accepts only a name. It cannot give options.
- `agent guardrails install` and `prune` do not read the routes of workers. When only a route needs a package, `prune` can offer to delete it. The next start of that worker asks for it again.
