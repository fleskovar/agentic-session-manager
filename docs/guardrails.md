<!-- "npm run docs" writes this file from the code. Do not edit it. -->

# Guardrail index

All guardrails that come with the tool. [Guardrails](features/guardrails.md) explains how they control an agent. You can also write your own check in TypeScript.

## Hooks

The key `on` in `guardrail.yml` selects the hooks. All guardrails work in OpenCode and in Claude Code.

| Hook | The guardrail runs | Event in Claude Code |
| --- | --- | --- |
| `start` | before the agent starts | `UserPromptSubmit`, before the first message of a conversation |
| `before-tool` | before a tool call | `PreToolUse` |
| `after-tool` | after a tool call | `PostToolUse` and `PostToolUseFailure` |
| `stop` | when the agent wants to finish | `Stop`, after each answer |

[Guardrails in Claude Code](features/claude-code/guardrails.md) has the details.

## Built-in checks

| Name | Description |
| --- | --- |
| [`command`](#command) | Runs a command, for example tests, a linter or a type checker. An exit code that is not 0 blocks, and the output is the reason. |
| [`protected-files`](#protected-files) | Restores the files that the agent must not change, and tells the agent. |
| [`coverage-floor`](#coverage-floor) | Blocks when the test coverage is lower than at the start of the session. |
| [`python-tests`](#python-tests) | Runs only the Python tests that the changes of the agent affect, with `pytest`. |
| [`csharp-tests`](#csharp-tests) | Runs only the C# test projects that the changes of the agent affect, with `dotnet test`. |
| [`cdec`](#cdec) | Checks the architecture rules of the project with `cdec`. |

To use a check, add it to the key `guardrails` of a session type. You can use one check more than one time, with a different `name` and different `options`:

```yaml
guardrails:
  - { use: command, name: tests-web, options: { run: npm test --prefix web } }
  - { use: command, name: lint-web, options: { run: npm run lint --prefix web } }
```

To share the settings between session types, write them in `.asm/guardrails/<name>/guardrail.yml`, and add `<name>` to `guardrails`. [Options in a session type](features/guardrails/session-options.md) explains the two forms. [Built-in checks](features/guardrails/built-in-checks.md) has examples and limits.

### `command`

Runs a command, for example tests, a linter or a type checker. An exit code that is not 0 blocks, and the output is the reason.

Runs at the moment that you select with the key `on`. The default is `stop`: when the agent wants to finish.

| Option | Value | Description |
| --- | --- | --- |
| `run` (required) | text | The command. `{python}` becomes the command of `tools.python` in `config.yml`, and the same applies to each other tool. |
| `fix` | text | A command that runs before `run`, for example a formatter. |
| `timeout` | number | The time limit of each command in seconds. The default is 300. |

### `protected-files`

Restores the files that the agent must not change, and tells the agent.

Runs before the agent starts, after a tool call, and when the agent wants to finish.

| Option | Value | Description |
| --- | --- | --- |
| `files` (required) | list | The files, as paths or patterns, for example `docs/**`. |
| `new_files` | `allow` or `delete` | What to do with a new file that matches `files`. The default is `allow`. |

### `coverage-floor`

Blocks when the test coverage is lower than at the start of the session.

Runs before the agent starts and when the agent wants to finish.

| Option | Value | Description |
| --- | --- | --- |
| `run` (required) | text | The command that prints the coverage. |
| `pattern` | text | A regular expression with one group that contains the coverage. The default is the last percentage of the output. |
| `max_decrease` | number | The permitted decrease in points. The default is 0. |
| `timeout` | number | The time limit of each command in seconds. The default is 300. |

### `python-tests`

Runs only the Python tests that the changes of the agent affect, with `pytest`.

Runs before the agent starts and when the agent wants to finish.

| Option | Value | Description |
| --- | --- | --- |
| `args` | text | More arguments for `pytest`, for example the folder of the tests. |
| `timeout` | number | The time limit of each command in seconds. The default is 300. |

### `csharp-tests`

Runs only the C# test projects that the changes of the agent affect, with `dotnet test`.

Runs before the agent starts and when the agent wants to finish.

| Option | Value | Description |
| --- | --- | --- |
| `args` | text | More arguments for `dotnet test`. |
| `timeout` | number | The time limit of each command in seconds. The default is 300. |
| `test_projects` | list | The test projects that the check cannot find, as paths or patterns of `.csproj` files. |

### `cdec`

Checks the architecture rules of the project with `cdec`.

Runs before the agent starts and when the agent wants to finish.

| Option | Value | Description |
| --- | --- | --- |
| `rules` | list | The rule files in `.cdec/rules/`. The default is all rules. |
| `duplicates` | group | Also blocks new duplicate code. |
| `duplicates.threshold` (required) | number | How similar two parts of the code must be, from 0 to 1. |
| `duplicates.min_tokens` (required) | whole number | The smallest size of the code that the check compares, in tokens. |
| `duplicates.source` | text | The folder that the check compares. The default is the folder in the configuration of `cdec`. |
| `timeout` | number | The time limit of each command in seconds. The default is 300. |

## Ready-made guardrails

The tool copies these guardrails into your project with the session types that use them. You can then change your copy.

| Name | Description | Check | Session types |
| --- | --- | --- | --- |
| [`approval-paths`](../templates/.asm/guardrails/approval-paths/guardrail.yml) | A person approved each change of a protected file in the reviewed feature | `command` | `supervisor` |
| [`other-author`](../templates/.asm/guardrails/other-author/guardrail.yml) | The reviewer wrote no commit of the reviewed feature | `command` | `supervisor` |
| [`read-only`](../templates/.asm/guardrails/read-only/guardrail.yml) | The supervisor changed no file | `command` | `supervisor` |
| [`review-done`](../templates/.asm/guardrails/review-done/guardrail.yml) | The conditions of the reviewed feature pass, its branch is in the local main, and the feature closes | `command` | `supervisor` |
| [`tests`](../templates/.asm/guardrails/tests/guardrail.yml) | The tests and the checks of the project pass | `command` | `bug-fixer`, `developer`, `senior-developer` |
| [`ticket-actions`](../templates/.asm/guardrails/ticket-actions/guardrail.yml) | The agent did what each due action of the ticket asks | `command` | `bug-fixer`, `developer`, `senior-developer`, `software-architect`, `supervisor`, `technical-product-manager` |
| [`ticket-done`](../templates/.asm/guardrails/ticket-done/guardrail.yml) | The conditions of the ticket pass, and the ticket closes | `command` | `bug-fixer`, `developer`, `senior-developer`, `software-architect`, `technical-product-manager` |
| [`ticket-start`](../templates/.asm/guardrails/ticket-start/guardrail.yml) | The board knows when the work on the ticket started | `command` | `bug-fixer`, `developer`, `senior-developer`, `software-architect`, `technical-product-manager` |
