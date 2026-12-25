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

It makes one local commit for each finished ticket and never pushes. See [Worker](docs/features/worker.md) for the worker file and the escalation settings.

To run several agents at the same time, give each one a git worktree. `agent stats` shows the cost and the failures of each session type.

```sh
agent run developer --worktree night-1
agent stats
```

The [feature map](docs/features/index.md) describes each feature and its limits.

A session type runs commands on your computer. Read a session type from another person before you use it.

## Develop

```sh
npm test
npm run typecheck
```
