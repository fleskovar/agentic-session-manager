# Contribute

## Prepare

You need Node 24 or later, `git` and [`apm`](https://github.com/microsoft/apm).

```sh
npm ci
npm link      # makes the command asm available
```

Node runs the TypeScript files directly. There is no build step.

## Check a change

```sh
npm run typecheck
npm test
```

- `npm test` also writes the [guardrail index](docs/guardrails.md) from the code. Commit that file when it changes.
- The tests start the real OpenCode with a local stand-in for the model. They need no API key.
- Two tests need `pytest-testmon` and `dotnet`. They run only when `ASM_TEST_PYTHON` and `ASM_TEST_DOTNET` contain the paths of these tools.

## Structure of the code

| Folder | Content |
| --- | --- |
| `src/entry` | The command line, and the plugin that OpenCode loads |
| `src/application` | What the tool does: sessions, workers, squads and worktrees |
| `src/infrastructure` | The contact with files, git, OpenCode, `apm` and the board |
| `src/domain` | The types that all layers share |
| `templates` | The ready-made session types, guardrails, workers and squads |
| `packages/asm` | The `apm` package with the skills for agents |
| `test` | The tests |

A file imports only from its own layer or from a lower one. `test/layers.test.ts` checks the imports. The folder `.cdec` has the same rules for the types. To check them, install [`cdec`](https://github.com/fleskovar/code-constraints) and run `cdec check`.

The [architecture](docs/architecture.md) explains the design, and names the file where each type of change starts.

## Before a pull request

1. Add a test that fails without your change.
2. Update the document of the feature in [docs/features](docs/features/index.md).
3. Write the reason of the change in the commit message.
