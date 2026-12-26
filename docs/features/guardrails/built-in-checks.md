# Built-in checks

Four guardrails compare the result with the start of the session. They select their hooks (`start` and `stop`), so `on` is not permitted.

The examples show the content of `guardrail.yml`. A [session type](session-options.md) can also contain `use` and `options` directly.

## coverage-floor

```yaml
use: coverage-floor
options:
  run: "{python} -m pytest --cov=src"
  max_decrease: 0      # points. The default is 0
  pattern: 'TOTAL.*?(\d+)%'   # optional. The default is the last percentage of the output
```

- The command runs before the agent starts and when the agent stops. A command that prints no coverage stops the start.
- The precision is the precision of the command output. With whole numbers, a decrease of less than 1 point can stay hidden.
- Put files such as `.coverage` in `.gitignore`. If you do not, a worker commits them.

## python-tests

```yaml
use: python-tests
options: { args: "-q tests/unit", timeout: 600 }
```

- The guardrail runs only the tests that the changes affect. It needs `pytest` and `pytest-testmon`. The tool offers to [install them](packages.md) when a session starts.
- `pytest-testmon` selects the tests. The first session of a project runs all tests. The data file stays outside the project for later sessions. Each value of `args` has its own data file, so a new value runs all its tests one time.
- `pytest-testmon` follows Python code. It does not see a change in a data file that a test reads.

## csharp-tests

```yaml
use: csharp-tests
options: { args: "--no-restore", timeout: 600 }
```

- The guardrail finds the changed files since the start, then the test projects that use them through `ProjectReference`. It runs `dotnet test` for each one.
- A changed `.props` file, `.targets` file, `global.json` or `.editorconfig` runs all C# test projects. A linked source file runs the projects that link it.
- The guardrail does not evaluate MSBuild conditions or properties. If `Microsoft.NET.Test.Sdk` is only in a `.props` file, list the projects in `test_projects`.

## cdec

```yaml
use: cdec
options:
  rules: [architecture]       # optional. Files in .cdec/rules/. The default is all rules
  duplicates: { threshold: 0.8, min_tokens: 40 }   # optional
```

- Each rule violation with the severity `error` blocks, also when it existed before the session.
- With `duplicates`, only new pairs of duplicate code block.
- Also protect `.cdec/**` with `protected-files`. Without this, the agent can record an exception.

## Tools

The guardrails use `tools.python`, `tools.dotnet` and `tools.cdec` from `.agent_sessions/config.yml`. The defaults are `python`, `dotnet` and `cdec`.
