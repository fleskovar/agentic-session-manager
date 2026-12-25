# Agent sessions

`agent` starts an OpenCode agent on a project with a selected set of skills, sub-agents, MCP servers and permissions. It keeps this set in a temporary folder, so the project files do not change.

## Requirements

- Node 24 or later
- [`apm`](https://github.com/microsoft/apm)
- Credentials for a model provider. For example, set `ANTHROPIC_API_KEY`.

## Install

```sh
npm install
npm link
```

## Use

```sh
agent session list
agent session new reviewer
agent session new developer --prompt "Add a test for applyOverrides"
```

A session type is a file `.agent_sessions/session_types/<name>/session.yml`. This project has two examples. The [specification](docs/spec/mvp.md) describes all keys.

A guardrail is a check, for example "all tests pass". The agent cannot finish until its guardrails pass. This project has two examples in `.agent_sessions/guardrails/`.

A worker does the tickets of a [light-plan](https://www.npmjs.com/package/light-plan) board with no person present:

```sh
agent run developer
```

It makes one local commit for each finished ticket. An agent can push only when its session type allows it. See [Worker](docs/features/worker.md) for the worker file and the escalation settings.

To run several agents at the same time, give each one a git worktree. `agent stats` shows the cost and the failures of each session type.

```sh
agent run developer --worktree night-1
agent stats
```

A session type runs commands on your computer. Read a session type from another person before you use it.

## Documents

- [Tutorials](docs/guides/tutorials.md): use and test each function, step by step.
- [Squad quick start](docs/guides/squad-quick-start.md): developer agents and a lead agent that work with tickets and pull requests.
- [Architecture](docs/architecture.md): the design, and how the code works.
- [Feature map](docs/features/index.md): each feature and its limits.
- [Open items](docs/open-items.md): what is not tested, and the next steps.

## Develop

```sh
npm test
npm run typecheck
```
