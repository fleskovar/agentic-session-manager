# Agentic Session Manager

`asm` starts an OpenCode agent on a project with a selected set of skills, sub-agents, MCP servers and permissions. It keeps this set in a temporary folder, so the project files do not change.

## Requirements

- Node 24 or later
- [`apm`](https://github.com/microsoft/apm)
- An account for each model that you use. The ready-made session types use OpenCode, a Claude subscription and an Anthropic API key. The first start of an agent asks for each missing account.

## Install

```sh
npm install
npm link
```

An earlier version had the name `agent-sessions` and the command `agent`. To change to this version:

1. Remove the old command: `npm uninstall --global agent-sessions`. If npm leaves a broken link, remove it too: `rm "$(npm prefix --global)/bin/agent"`.
2. Run `npm link` in the folder of this repository.
3. In each project, move the folder `.agent_sessions` to `.asm`. Until then, `asm` stops and prints the command that moves it.
4. In each worker file, write `[asm, provider, lpm]` in place of `[agent, provider, lpm]`.
5. To keep the records and the test data, move `~/.local/state/agent-sessions` to `~/.local/state/agentic-session-manager`.

## Use

```sh
asm session templates                  # the ready-made session types
asm session add                        # copy one into the project, to read and change it
asm session new                        # select one from a list, and start it
asm login anthropic                    # replace the account of a provider, for example after a wrong key
asm session new developer+python --prompt "Add a test for the parser"
```

There are ready-made types for a developer, a bug fixer, a product manager and a software architect. A flavor adapts a type to a language or a domain: `python`, `typescript`, `csharp`, `game-dev` or `unity`. You can add more than one, for example `developer+csharp+game-dev`. The first start copies the type and its guardrails into your project, so you can change them.

A session type is a file `.asm/session_types/<name>.session.yml`. It can also run the commands with which tools install their own skills, for example `apm_commands: [cdec apm install]`. The [specification](docs/spec/mvp.md) describes all keys.

A guardrail is a check, for example "all tests pass". The agent cannot finish until its guardrails pass. The [guardrail index](docs/guardrails.md) lists the guardrails that come with the tool.

A worker does the tickets of a [light-plan](https://www.npmjs.com/package/light-plan) board with no person present:

```sh
asm worker new nightly --interactive   # asks for the session type, the agent and the limits
asm run nightly
```

It makes one local commit for each finished ticket. An agent can push only when its session type allows it. See [Worker](docs/features/worker.md) for the worker file and the escalation settings.

A squad has developers, a senior developer and a supervisor that reviews their work. One file defines its agents, with their identities, roles, session types and flavors. One command starts them all:

```sh
asm squad new shop developer+python    # writes .asm/squads/shop.squad.yml
asm squad up shop                      # starts each agent in its own worktree
```

All agents use the board of the main checkout. To use a different one, write the key `board` in the squad file, the worker file or the session type, or set `LPM_BOARD_PATH`.

To run one worker beside your own work, give it a git worktree. `asm stats` shows the cost and the failures of each session type.

```sh
asm run nightly --worktree night-1
asm stats
```

A session type runs commands on your computer. Read a session type from another person before you use it.

## Documents

- [Quick start](docs/guides/squad-quick-start.md): start a session, then a squad of agents that works with tickets and pull requests.
- [Tutorials](docs/guides/tutorials.md): use and test each function, step by step.
- [Architecture](docs/architecture.md): the design, and how the code works.
- [Guardrail index](docs/guardrails.md): each guardrail that comes with the tool, with its options.
- [Feature map](docs/features/index.md): each feature and its limits.
- [Open items](docs/open-items.md): what is not tested, and the next steps.

## Develop

```sh
npm test
npm run typecheck
npm run docs         # updates the guardrail index from the code. npm test also does this
```
