# Model accounts

A person starts an agent without a login before it. The tool finds the accounts that the models need, and it starts the login of each missing account.

## Behavior

- `asm session new`, `asm run` and `asm squad up` check the accounts of all models. These are the models of the session, of its sub-agents, of each `route` of a worker, `synopsis_model` and `approval_model`.
- If a session type has packages and `apm` is absent, the tool asks for `apm` before the first login. See [Agent sessions](agent-sessions.md).
- `approval_model` needs its account in each permission mode, because `/mode auto` can use it at any time.
- In a terminal, the tool names the model and the account, says where to get the credential, and shows the login. The agent starts after the login.
- After a login that fails, or that the person cancels, the tool asks "Try again?". It repeats the login until it succeeds or the person says no.
- If Claude Code is absent, the tool shows its address and asks the same question. The person installs it in a second terminal, and the same command continues.
- When the person says no, the command stops with exit code 1. No package is installed, and no ticket is taken. The same command starts the login again.
- Without a terminal, or with `--yes`, a missing account stops the command. The message contains the command `asm login <provider>`.
- An environment variable that OpenCode knows, for example `ANTHROPIC_API_KEY`, is an account.
- `asm squad up` does all logins before it changes the board. It asks each question one time for all agents. It asks "Try again?" after each login that fails again.
- A session with a model of `claude-agent` uses the Claude subscription. The tool removes `ANTHROPIC_API_KEY` for this session and prints a line. If the session also uses `anthropic`, the tool asks for the key one time, and OpenCode keeps it.
- If the account does not offer a model, the tool asks if it must start. If the person says no, it offers a login with a different account. Without a terminal, it prints a warning and starts.
- A free model of OpenCode needs no account and no credit. See [Free models](#free-models).
- The tool does no check for a provider in `opencode.providers` of the session type.
- `asm login <provider>` connects an account. For a connected account, the new login becomes the active one.
- The check takes about 1 second.

## Free models

OpenCode offers some models at no cost, for example `opencode/deepseek-v4.1-flash-free`. `asm` permits them, and it does not select a model for you. You decide which model gets your code, at your own risk.

- **Read the terms of each model first:** <https://opencode.ai/docs/zen/>. The terms are different for each free model, and they can change.
- Some providers keep what the agent sends, or use it to improve their models. This includes your prompts, the files that the agent reads and the output of its commands. OpenCode says for some of these models: do not submit personal or confidential data.
- OpenCode offers a free model for a limited time, and some only in certain regions. An agent then stops, because its model is not available.
- `npx opencode models`, in the folder of this repository, prints the names.
- In a session in the terminal, OpenCode can replace a model that it does not have. It selects a different model of a provider that the session uses, also a free one. Before the start, the tool says this and asks. The line below the input field shows the model in use.
- A worker, a sub-agent and a session with `--prompt` do not change the model. They stop with the error `Model unavailable`.
- To turn off the free models, set the variable of OpenCode: `export OPENCODE_DISABLE_FREE_MODELS=1`.

## Code

- `src/application/model-access.ts`, `ModelAccess`: the check before a start. `src/entry/cli.ts` and `SquadRunner` call it.
- `src/domain/session-models.ts`, `SessionModels`: the models and the providers of a session type.
- `src/infrastructure/opencode/model-account.ts`, `ModelAccount`, `ClaudeAccount`: one account and its login.
- `src/infrastructure/opencode/open-code.ts`, `OpenCode`: the commands `auth list`, `auth login` and `models`.
- Tests: `test/accounts.test.ts`

## Rules

- With a person at the terminal, do not stop with a command that the person must run. Ask a question, and do the step.
- Do not use an earlier answer for a question that one agent repeats. The login would repeat without an end.
- Do not read, print or store a key. OpenCode and Claude Code do the login.
- Do not turn off a model for the user. The documents name the risk, and the user decides.
- Do not use `opencode models` to find a missing account. Only the provider `opencode` is different: without an account, it lists only its free models. For other providers, it also lists the models of a provider that only the global OpenCode file names.
- Ask Claude Code for its login too. OpenCode connects to Claude Code also when Claude Code has no login.
- Do not stop when a model is not in the list. The list can possibly be incomplete.
- OpenCode accepts a wrong key, and the tool cannot see it. The session then fails, and `asm login` replaces the key.

## Related

- [Agent sessions](agent-sessions.md), [Worker](worker.md) and [Squads](squads.md): the commands that do the check.
