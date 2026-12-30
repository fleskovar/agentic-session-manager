# Limits

This document lists what the tests do not cover, and what `asm` cannot do now.

## What the tests do not cover

The tests run the real OpenCode, `apm`, `git` and `lpm`. A small local server takes the place of the model.

| Area | Tested with | Not tested |
| --- | --- | --- |
| `lpm` | The version in the `PATH`. Without it, the tests that need a board do not run | A board with thousands of tickets |
| Models | A scripted model | How well a real model follows the reasons of a guardrail |
| Model accounts | The login prompt of OpenCode with a false key, and a stand-in for `claude` | The login pages of OpenCode and Claude in the browser |
| Packages of the guardrails | A real environment with pip and `pytest-testmon` | uv, Poetry, and npm with a real registry |
| Synopses | A scripted model | How well a real cheap model describes a conversation |
| Costs | A scripted model with a price | The prices of OpenCode for a real model |
| Pull requests | A local git repository and a stand-in for `gh` | GitHub |
| Claude Code | The real command `claude` with a stand-in for the model | The window of VS Code |
| Systems | macOS | Linux and Windows. Windows will probably not work, because the commands use the syntax of a POSIX shell |
| C# tests | A sample with 4 projects | A large solution with conditions in the project files |
| Duration | Runs of about 1 minute | A worker or a squad that runs for hours |

## Known limits

- **The rules are not a sandbox.** An agent has your rights on the computer. For work without supervision, use a container or a separate account.
- **OpenCode is pinned to version 2.6.7.** The `stop` guardrails use the hook `experimental.idle`, which can change. Run `npm test` before you accept a new version.
- **`package.json` overrides three packages.** `@opencode/plugin` 2.6.7 needs versions of `minimatch`, `glob` and `tar` with known vulnerabilities. When you update OpenCode, delete the key `overrides` and run `npm audit`. Keep the key only if the report is not empty.
- **The tool is not on npm.** Node does not run TypeScript from `node_modules`, so a published package needs a build step. Install it from this repository.
- **Python packages need pip.** With uv or Poetry, install the packages of the guardrails yourself. See [Packages](features/guardrails/packages.md#limits).
- **The worker commits all files that git does not ignore.** Put reports such as `.coverage` in `.gitignore`.
- **Settings that git ignores may have no protection.** A worker may not restore changes in `.asm/` when git ignores this folder.
- **A worker that you kill does not return its ticket.** The ticket stays `in_progress`. Ctrl+C returns it.
- **The cost of a synopsis is not in the statistics.** OpenCode does not report the cost of this request. Thus `asm stats` and `max_cost` do not include it.
- **The conversation index does not see shell commands.** A document that a command such as `cat` or `sed` opens is not in the lists.
- **A squad needs an open terminal.** `asm squad up` has no background mode.
- **Claude Code gets only a part of a session type.** `asm claude session new` installs the skills, the sub-agents, the instructions, the MCP servers, the guardrails and the permission rules, and selects the smaller models. An `allow` rule approves nothing there. [Permissions in Claude Code](features/claude-code/permissions.md#limits) has the other limits. Workers and squads do not run there.
- **The time limit of a guardrail in Claude Code cannot stop all code.** An endless loop or `execSync` in a `guardrail.ts` stops only when Claude Code stops the hook. [Guardrails in Claude Code](features/claude-code/guardrails.md#limits) has the other limits.
- **One ready-made provider.** `asm` supports `light-plan`. A provider command of your own can connect a different work queue. `asm squad new` and the ready-made guardrails for tickets need `lpm`.
