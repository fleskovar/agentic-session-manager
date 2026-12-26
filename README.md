# Agent sessions

`agent` starts an OpenCode agent on a project with a selected set of skills, sub-agents, MCP servers and permissions. It keeps this set in a temporary folder, so the project files do not change.

## Requirements

- Node 24 or later
- [`apm`](https://github.com/microsoft/apm)
- An account for each model that you use. The ready-made session types use OpenCode, a Claude subscription and an Anthropic API key. The first start of an agent asks for each missing account.

## Install

```sh
npm install
npm link
```

## Use

```sh
agent session templates                  # the ready-made session types
agent session add                        # copy one into the project, to read and change it
agent session new                        # select one from a list, and start it
agent login anthropic                    # replace the account of a provider, for example after a wrong key
agent session new developer+python --prompt "Add a test for the parser"
```

There are ready-made types for a developer, a bug fixer, a product manager and a software architect. A flavor adapts a type to a language or a domain: `python`, `typescript`, `csharp`, `game-dev` or `unity`. You can add more than one, for example `developer+csharp+game-dev`. The first start copies the type and its guardrails into your project, so you can change them.

A session type is a file `.agent_sessions/session_types/<name>.session.yml`. It can also run the commands with which tools install their own skills, for example `apm_commands: [cdec apm install]`. The [specification](docs/spec/mvp.md) describes all keys.

A guardrail is a check, for example "all tests pass". The agent cannot finish until its guardrails pass. The [guardrail index](docs/guardrails.md) lists the guardrails that come with the tool.

A worker does the tickets of a [light-plan](https://www.npmjs.com/package/light-plan) board with no person present:

```sh
agent worker new nightly --interactive   # asks for the session type, the agent and the limits
agent run nightly
```

It makes one local commit for each finished ticket. An agent can push only when its session type allows it. See [Worker](docs/features/worker.md) for the worker file and the escalation settings.

A squad has developers, a senior developer and a supervisor that reviews their work. One file defines its agents, with their identities, roles, session types and flavors. One command starts them all:

```sh
agent squad new shop developer+python    # writes .agent_sessions/squads/shop.squad.yml
agent squad up shop                      # starts each agent in its own worktree
```

All agents use the board of the main checkout. To use a different one, write the key `board` in the squad file, the worker file or the session type, or set `LPM_BOARD_PATH`.

To run one worker beside your own work, give it a git worktree. `agent stats` shows the cost and the failures of each session type.

```sh
agent run nightly --worktree night-1
agent stats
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
