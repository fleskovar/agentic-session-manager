---
name: asm-set-up-squad
description: Sets up a squad of coding agents in a project with the commands `asm squad new` and `asm squad up`. Connects the accounts of the models, creates and changes the squad file, and starts the agents on a light-plan (lpm) board. Use when someone wants to install, start or repair a squad. Also use to add an agent or a language, select a different board, or change the model of an agent.
---

# Set up the squad

The `asm` command creates all files. Do not write them yourself, and do not copy them from a different project.

You need `asm`, `lpm`, `apm`, `claude`, `cdec` and `pmt`. The project needs a branch `main` and tests that pass. It needs no remote: a finished feature goes into the local `main`, and no agent pushes.

## 1. Connect the accounts

| Agent | Model in its session type | Account |
| --- | --- | --- |
| Developers | `opencode/deepseek-v4.1-flash`, effort `max` | OpenCode |
| Senior developer, troubleshooter and product manager | `claude-agent/opus`, effort `high` | Claude subscription |
| Supervisor | `anthropic/claude-fable-5-2` | Anthropic API key |
| Sub-agent `explore` of each agent | `opencode/muse-ember-1.1#max` | OpenCode |

Do not ask the person to log in first. `asm squad up` starts the login of each missing account before it starts the agents, and repeats a login that fails. A person must answer in a terminal, because a login needs a password or a key. To replace an account, for example after a wrong key, the person runs:

```sh
asm login opencode         # the OpenCode account
asm login claude-agent     # the Claude subscription, in Claude Code
asm login anthropic        # asks for the API key
```

- **Do not read or print a key.** OpenCode and Claude Code store it.
- **The agents with Opus use the subscription.** `asm` removes the variable `ANTHROPIC_API_KEY` from their sessions, because Claude Code would use the key first.
- **Most OpenCode models need credit.** If the account does not offer a model, `asm` stops with `Model unavailable`. It never uses a different model. The free models need no account, but some of their providers keep or use the code. Let the user decide, and do not select a free model without a question. With an OpenCode Go plan, write `opencode-go/` in place of `opencode/`.
- **`opus` is a name for the newest Opus** that your Claude Code knows. In December 2026, it is Claude Opus 5.6. An update of Claude Code can change it.
- **A subscription has a usage limit.** At the limit, the agent returns its ticket and stops. Start it again later.

## 2. Create the squad

1. If the project has no `.cdec` folder, run `cdec init --lang <language> --source <folder>`. If it has no `pmt.yml`, run `pmt init`.
2. If the project has no board, the person runs `asm lpm init` in a terminal. It asks for the test command, the folders, and the files that only a person can approve. It also shows the commands that the tickets run, and asks one time to approve them. Do not approve them for the person with `--yes`.
3. Select one developer for each language of the project. Add flavors to `developer` with `+`: `python`, `typescript`, `csharp`, `game-dev` and `unity`. For a different language, use `developer` without a flavor.
4. Run the command with a name for the squad:

```sh
asm squad new shop developer+python developer+typescript
```

It adds these items, and never replaces a file:

| Item | Content |
| --- | --- |
| `.asm/squads/shop.squad.yml` | The agents, with their roles, session types, helpers and limits. The comments in the file explain each key |
| `.asm/session_types/*.session.yml` | The model, the instructions, the packages and the permissions |
| `.asm/guardrails/` | The checks that must pass before an agent can finish |
| `.asm/config.yml` | The preparation of the worktrees |
| Members of the board | `Human Supervisor`, one person for each agent, and one role for each type of developer |

The test command of the board is already in the guardrail `tests`. For a board that `asm lpm init` did not create, add `--test-command "<command>"`.

In this example, the agents are `python-developer`, `typescript-developer`, `senior-developer`, `troubleshooter`, `product-manager` and `supervisor`. Their roles are `Python Developer`, `TypeScript Developer`, `Senior Developer` and `Product Manager`. The troubleshooter and the supervisor have no role. `lpm team` shows all members.

To get two developers of the same type, name the type two times. Their names are then `python-developer-1` and `python-developer-2`, and they share the role `Python Developer`.

## 3. Examine the files

1. In `guardrails/tests/guardrail.yml`, make sure that `run` is the test command and that it passes. While it fails, no agent can finish a ticket.
2. In `config.yml`, name the files that git ignores and that the tests need, for example `copy: [.env]`.
3. In the squad file, set `max_cost` for each agent. It is a limit in US dollars for one run.
4. Run `asm session list`. It reports each error in the session types.
5. In `guardrails/approval-paths/guardrail.yml`, make sure that the two lists name each file that only a person can approve.
6. Show the squad file to the person. After the person agrees, commit `.gitignore`, `.asm`, `.cdec`, `pmt.yml` and `docs/product` to `main`. The agents use the files of the local `main`.

## 4. Start the squad

The person runs this command in a terminal, in the main folder of the project. The command stays open and prints the work of all agents:

```sh
asm squad up shop                       # all agents
asm squad up shop python-developer      # only the agents that you name
```

Each agent works in the worktree `../<project>-worktrees/<agent>`. Do not edit files there.

The agents run in the background. In a terminal, the command then opens the cockpit, which shows each agent, its ticket and its cost. The agents continue after the person closes it. Use these commands later:

```sh
asm cockpit shop                       # opens the cockpit again. It needs a terminal, so the person runs it
asm squad down shop                    # stops all agents. Each one saves its changes and returns its ticket
```

Without a terminal, `asm squad up` prints the lines of the agents and waits until they stop. Ctrl+C then stops them.

The main folder must stay on the branch `main`, because the guardrail `review-done` merges each approved feature there. Its files thus change while the squad works. If the project has a remote, the person pulls before a run and pushes after it.

To plan with an agent, the person uses `asm session new technical-product-manager`. It writes the requirements and creates the tickets with the skill `asm-assign-tickets`. `asm lpm review <ticket>` opens a design for the approval.

Do the first run with one small feature, and look at it while it works. `asm stats` shows the cost of each session type.

## Change the squad

Stop the squad, change the file, and commit it to `main`. Then run `asm squad up` again. It adds new agents and roles to the board.

| Change | Do this |
| --- | --- |
| One more agent | Add an entry to `agents` in the squad file |
| One more language | Add the agent, and add its flavor to the senior developer: `session_type: senior-developer+python+csharp` |
| Different names or roles | Change them in the squad file. Then remove the old members with `lpm rm <id>` |
| A different helper | Change `escalate`. It names an agent, or a person on the board |
| Agents that decide alone | Write `autonomy: auto` beside `agents`, or in the entry of one agent. A ticket that an agent cannot do then waits for a person, and not for the helper |
| A different board | Write its folder in the key `board`, beside `agents`. For a path that is different on each computer, set the variable `LPM_BOARD_PATH` |
| A different model | Change `model` and `effort` in the session type. For a cheaper agent, decrease `effort` first, and compare the results with `asm stats` |
| The package of a tool, for example `cdec` | Add its command to `apm_commands` in the session type: `apm_commands: [asm apm install, cdec apm install]` |
| Rules for one language | Change its entry in `flavors` in the session type |

The board ignores the case of a name. Thus an agent `supervisor` and a role `Supervisor` cannot exist together.

## Repair the squad

| Symptom | Cause and solution |
| --- | --- |
| `There is no light-plan board` | Do step 2.2 |
| `The session type ... is of an earlier version`, or a guardrail `published` that refuses each review | See [Update an earlier squad](#update-an-earlier-squad) |
| A worker waits for a branch | A different worktree uses it. `git worktree list` shows which one. After a killed worker, run `git switch --detach` in its worktree |
| `The main checkout ... is not on the branch main` | The person runs `git switch main` in the main folder |
| `needs the account ... Connect it in a terminal` | A person runs the command `asm login <provider>` of the message |
| `The command "agent" is now "asm"` | The project uses the old names. After the person agrees, run the `mv` command of the message. In a worker file, write `[asm, provider, lpm]` |
| The session types are folders that contain `session.yml` | An earlier version of this skill copied them. Remove the folders `workers` and `session_types` of `.asm`, after the person agrees. Then do step 2 |
| `lpm worktree link` fails | Remove it from `run` in `config.yml`. The agents find the board without it |
| An agent gets no ticket | The ticket needs the agent or its role as assignee, no flag, and finished dependencies |
| Each ticket goes to a helper | Run the test command in the worktree. If it fails without a change, a file is absent. Add it to `copy` or `link` in `config.yml` |
| One agent stopped, and the others work | Read its last lines. The cockpit shows them with the key `l`. After you solve the problem, start it with the key `s`, or with `asm squad up <squad> <agent>` |

## Update an earlier squad

Earlier squads pushed to `origin` and merged pull requests. Now the squad merges into the local `main`, and the skills of this package describe only this way. No command changes the files of an earlier squad.

Ask the person first, because the person can have changed these files. Then:

1. Stop the squad, and let the open features end or return their tickets.
2. Move the squad file, the session types of the squad, and the guardrails `published` and `review-done` out of `.asm`.
3. Run `asm squad new` with the same names. It adds the new files.
4. Copy the changes of the person from the old files to the new ones.
5. The board stays as it is. `asm lpm init` refuses a project with a board, so the types and the named conditions of the board template are absent there. The person can copy them from `templates/board/squad.yml` of `asm` to `.lpm/config.yml`.
