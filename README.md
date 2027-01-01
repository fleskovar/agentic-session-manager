# Agentic Session Manager

`asm` starts [OpenCode](https://opencode.ai) agents with exactly the skills, sub-agents, MCP servers, permissions and checks that a task needs.

An agent harness normally reads its settings from the project folder, so all agents of a project get the same set. `asm` builds a temporary folder for each session and starts the agent with it. Your project files do not change, and agents with different settings can work on one project at the same time.

- **Session types.** A YAML file defines the model, the instructions, the packages and the permissions of an agent. Flavors adapt it to a language or a domain.
- **Guardrails.** An agent cannot finish until its checks pass: tests, coverage, protected files, architecture rules or a command of your own.
- **Workers.** A worker does the tickets of a work queue with no person present. It makes one commit for each ticket, and asks for help when it cannot continue. `asm` has a provider for [light-plan](https://www.npmjs.com/package/light-plan) boards, and a command of your own can connect a different queue.
- **Squads.** One file defines a team of agents, and one command starts it.
- **Cockpit.** One terminal screen shows what each agent does, its tickets and its cost. You can send a message to an agent, and stop, start or copy a worker.
- **Conversation index.** Each session gets an entry with a synopsis, its tickets and its documents. A person or an agent can look up why something changed.
- **Records.** See the cost, the tokens and the failures of each session type.

> **Status:** early version, tested on macOS with a scripted model. Read the [limits](docs/limitations.md) before you let an agent work alone.

## Install

You need Node 24 or later and [`apm`](https://github.com/microsoft/apm). In a copy of this repository, run:

```sh
npm install
npm link
```

A worker for a light-plan board also needs `lpm`: `npm install --global light-plan`. `asm` works without it.

You also need an account for each model that you use. The ready-made session types use OpenCode, a Claude subscription and an Anthropic API key. The first start of an agent asks for each missing account.

## Start a session

Go to your project, then:

```sh
asm session templates                  # the ready-made session types
asm session add                        # copy one into the project, to read and change it
asm session new                        # select one from a list, and start it
asm session new developer+python --prompt "Add a test for the parser"
```

There are ready-made types for a developer, a bug fixer, a product manager and a software architect. Add one or more flavors with `+`: `python`, `typescript`, `csharp`, `game-dev` or `unity`.

The agents of these types also have the skills of `asm`, for example to look up an earlier conversation. To give the skills to a different agent, for example Claude Code, run this command in your project:

```sh
asm apm install --target claude        # after each upgrade of asm, run it again
```

A session type is a file in your project, `.asm/session_types/<name>.session.yml`:

```yaml
description: Writes code, with tests
instructions: Write a test for each behaviour.
model: anthropic/claude-sonnet-5-6
effort: high
permissions:
  - { action: shell, resource: "git push *", effect: deny }
guardrails: [tests]
```

To change the model of many session types in one place, give it a name in `.asm/models.yml`, and write the name in `model`:

```yaml
high_intelligence: anthropic/claude-opus-5-6#high
cheap: anthropic/claude-haiku-5-5
```

`asm` also permits the free models of OpenCode. Some of their providers keep or use your code, so read [Free models](docs/features/model-accounts.md#free-models) before you select one.

The [specification](docs/specification.md#4-files) describes all keys. The [guardrail index](docs/guardrails.md) lists the checks that come with the tool.

**Security:** a session type runs commands on your computer. Read a session type from another person before you use it.

## Let agents do tickets

One worker:

```sh
asm worker new nightly --interactive   # asks for the session type, the agent and the limits
asm run nightly --worktree night-1     # works in its own git worktree
```

A squad with developers, a senior developer, and a supervisor that reviews their work:

```sh
asm squad new shop developer+python    # writes .asm/squads/shop.squad.yml
asm squad up shop                      # starts each agent in its own worktree, and opens the cockpit
asm cockpit                            # opens the cockpit again. The agents continue when it is closed
asm squad down shop                    # stops the agents, and each one returns its ticket
asm stats                              # shows the cost and the failures
```

An agent can push only when its session type allows it.

## Documentation

| Document | Content |
| --- | --- |
| [Quick start](docs/guides/squad-quick-start.md) | Start a session, then a squad that works on a board |
| [Quick start for the squad template](docs/guides/squad-template-quick-start.md) | Add a squad of 8 agents and a board to a project with one script |
| [Plan a product](docs/guides/product-planning.md) | Refine an idea, write a PRD and draft the architecture with Claude Fable 5.2 |
| [Tutorials](docs/guides/tutorials.md) | Use and test each function, step by step |
| [Features](docs/features/index.md) | Each feature, its behaviour and its limits |
| [Guardrail index](docs/guardrails.md) | Each guardrail that comes with the tool, with its options |
| [Specification](docs/specification.md) | The requirements and the format of the files |
| [Architecture](docs/architecture.md) | The design, and how the code works |
| [Limits](docs/limitations.md) | What is not tested, and what the tool cannot do |

## Contribute

See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[MIT](LICENSE)
