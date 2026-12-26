# Packages of the guardrails

A guardrail can need packages in the project, for example `pytest-testmon`. The tool knows them, installs them after a question, and deletes them when no guardrail needs them.

## Which packages

| Guardrail | Packages |
| --- | --- |
| `progressive-tests` with `language: python` | `pytest` and `pytest-testmon`. You do not list them |
| Other built-in guardrails | None |
| Your own guardrail, or a tool that a command needs | The key `dependencies` in `guardrail.yml` |

```yaml
use: progressive-tests
options: { language: python, args: "--cov=src" }
dependencies:
  python: ["pytest>=8", pytest-cov]   # a version for a built-in package, and one more package
  npm: ["eslint@^9"]
```

An entry in `dependencies` replaces the built-in entry for the same package. A package with a wrong version counts as missing, and the question shows the installed version.

## When the tool checks

| Command | Guardrails | A package is missing |
| --- | --- | --- |
| `agent session new` | Those of the session | The tool asks. After a yes, it installs the package, and the session starts |
| `agent run` | Those of the worker and of all its routes | The same. The worker takes no ticket before |
| `agent squad up` | Those of all agents that start | One question, before the first worktree |
| `agent guardrails install` | All in the project | One question for each language |

Without a terminal, or with `--yes`, the start of an agent stops with exit code 1. The message names the command `agent guardrails install`. A program can run this command with `--yes`.

A worker does not start while `pyproject.toml` has changes that are not committed. Commit the file, and start the worker again.

## Python

The tool installs with pip into the Python that `tools.python` names in `.agent_sessions/config.yml`. Without this key, it checks the active environment, but it installs nothing. The packages could go into the Python of the system.

The tool writes each package that it added in the group `guardrails` of `pyproject.toml`:

```toml
[dependency-groups]
dev = ["ruff"]                             # yours. The tool never changes it
guardrails = ["pytest", "pytest-testmon"]  # the tool changes only this entry
```

- The group is a Python standard (PEP 735). A new environment gets the packages with `pip install --group guardrails` (pip 25.1 or later), and also at the first start of an agent.
- A project without `pyproject.toml` gets a file with only this group.
- The group does not contain a package that the project lists itself, or that was in the environment before.
- When the tool cannot change the file safely, the file stays as it was. The message gives the lines to add. One example is a file with `dependency-groups = { ... }` on one line.
- `agent guardrails prune` deletes a package from the group and from the environment. When the project also lists the package, it stays in the environment.
- pip does not delete the packages that came with a deleted package, for example `coverage`.

## npm

The tool uses `npm install --save-dev`, so the packages are in `package.json`. This file has no groups. The tool thus keeps the list of the packages that it added on your computer, in `~/.local/state/agent-sessions`. `prune` works only on the computer and in the folder where you installed the package.

## Limits

- The tool uses only pip for Python. An environment of uv often has no pip. The tool then stops with a message, and you install the packages with uv. The check accepts them.
- The tool does not see packages that the project lists in `requirements.txt` or in the sections of Poetry.
