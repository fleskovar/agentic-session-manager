# Quick start: the squad template

The squad template is the folder `squad-kit`. Its script `setup.sh` adds a squad of 8 agents and a `light-plan` board to any project. This guide goes from the installation to the first feature that the squad merges.

> **Not tested yet:** Claude Fable 5.2, DeepSeek V4.1 Flash and Muse Ember 1.1 with the tickets of a board. Use a test project or a small feature first, and look at the work in the cockpit.

## The squad

| Agent | Model | Account | Work | Cost limit for one run |
| --- | --- | --- | --- | --- |
| `principal-engineer` | Claude Fable 5.2 | Anthropic API key | Approves designs, reviews and merges features | $40 |
| `technical-product-manager` | Claude Fable 5.2 | Anthropic API key | Writes requirements, plans the tickets | $20 |
| `senior-developer` | Claude Opus 5.6 | Claude subscription | Designs, failing tests, difficult code, defects | None |
| `software-engineer-1`, `software-engineer-2` | DeepSeek V4.1 Flash | OpenCode | Write the code of the features | $10 each |
| `junior-engineer-1`, `junior-engineer-2` | Muse Ember 1.1 | OpenCode | Make small and exact changes | $5 each |
| `documentation-engineer` | Muse Ember 1.1 | OpenCode | Writes the documents, releases the feature | $5 |

Each agent also uses Muse Ember 1.1 to search in files. You are `Human Supervisor` on the board: you approve the requirements and the critical changes.

## 1. Install the programs (one time)

You need `git`, Node 24 or later, Python with `pipx`, and a copy of the folder `squad-kit`.

| Program | Installation |
| --- | --- |
| `asm` | In the folder of this repository: `npm install`, then `npm link` |
| `apm` | `brew install apm`, or see <https://github.com/microsoft/apm> |
| `claude` | See <https://claude.com/claude-code> |
| `lpm` | `npm install --global light-plan` |
| `cdec` | `pipx install code-constraints` |
| `pmt` | In the folder of `pmt`: `pipx install .` |

## 2. Connect the accounts (one time)

```sh
claude                 # log in with your Claude subscription, then close it
asm login anthropic    # paste an API key from https://platform.claude.com/settings/keys
asm login opencode     # the account must have credit
```

`asm` never replaces a model. If an account does not offer a model, the agent does not start, and the message is `Model unavailable`. Without OpenCode credit, no agent of this squad starts, because each one uses Muse Ember 1.1.

**To work without OpenCode credit,** use free models. After the script of step 3, change these lines in `.asm/models.yml` of the project, and commit the file to `main`:

```yaml
engineer: opencode/deepseek-v4.1-flash-free#max
junior: opencode/muse-ember-1.1-free#max
documentation: opencode/muse-ember-1.1-free#max
search: opencode/muse-ember-1.1-free#max
```

You decide this at your own risk. Some free models keep your code, or use it to improve the model. OpenCode can remove a free model at any time. Read the terms of each model first: <https://opencode.ai/docs/zen/>.

## 3. Set up the project

1. Install the dependencies of the project, for example in `.venv` or `node_modules`. Do this before the agents start for the first time.
2. Go to the folder `squad-kit` and run the script. Give the project folder and its languages:

   ```sh
   ./setup.sh ~/projects/shop python
   ```

   The languages are `python`, `typescript`, `csharp`, `game-dev` and `unity`.
3. Answer the questions about the test command and the folders, and agree to the commit on `main`.

   The script creates the git repository if it is absent, the architecture rules (`cdec`), the product documents (`pmt`) and the board. It adds the agents to the board and runs the tests one time. It replaces no file, so you can run it again.
4. Go to the project. Run all the next commands there:

   ```sh
   cd ~/projects/shop
   ```

**If the project is empty,** make a first program with one test that passes. An agent can do it with you: `asm session new software-engineer+python`. Commit the result to `main`.

## 4. Plan a small feature

1. Start the technical product manager:

   ```sh
   asm session new technical-product-manager
   ```

2. Describe the feature, for example:

   ```text
   Customers must be able to use a discount code in the cart.
   Ask me about each open point. Write the requirements with pmt.
   Then plan the feature on the board with the skill asm-assign-tickets.
   ```

3. Answer its questions, then close the session.
4. Look at the tickets: `lpm ui`. Each ticket needs an assignee, conditions and the status `ready`. `lpm conditions list APP-6` shows the conditions of one ticket.
5. Make sure that the documents in `docs/` are committed to `main`: `git status docs`. The agents use the files of that branch.

## 5. Approve the requirements

No agent starts the feature before you approve its requirements.

```sh
lpm task next                            # shows the review that waits for you, for example APP-6
lpm set APP-6 --set decision=approved
lpm task done APP-6
```

## 6. Start the squad

For the first run, start only the agents that one feature needs:

```sh
asm squad up team senior-developer principal-engineer software-engineer-1 documentation-engineer
```

For all 8 agents, run `asm squad up team`. The cockpit opens, and each agent takes the tickets of its role:

| Step of the feature | Agent |
| --- | --- |
| Design | Senior Developer |
| Review of the design | Principal Engineer |
| Failing tests | Senior Developer |
| Code | Software Engineer, or Junior Engineer for a small change |
| Documents | Documentation Engineer |
| Review, and merge into `main` | Principal Engineer |

The tickets of one feature run one after the other. More engineers help only when the board has more features. If a ticket waits for an agent that does not run, select the agent in the cockpit and press `s`.

## 7. Control the squad

Select an agent or a ticket with the arrow keys, then press a key:

| Key | Result |
| --- | --- |
| Enter, Esc | Open the agent, go back |
| `m` | Send a message. The agent reads it after its present command |
| `i` | Stop the present command, and send a message |
| `o` | Open the live conversation. Ctrl+C goes back |
| `p` | Save the work and stop |
| `k`, then `y` | Stop immediately |
| `r` | Continue a ticket in NEEDS YOU |
| `s` | Start a stopped agent |
| `q` | Close the cockpit. The agents continue |

`asm cockpit team` opens the cockpit again. `asm squad down team` stops all agents.

## 8. Answer and check

```sh
lpm flag list                                # the tickets that wait for an answer
lpm comment APP-9 "Round to two decimals."   # your answer
lpm flag clear APP-9 --comment "Answered."
git log --first-parent main                  # the merged features
asm stats                                    # the cost of each session type
```

The squad merges into your local `main` and pushes nothing. Run `git push` when you agree with the result.

## Rules to remember

- Keep the main folder on the branch `main`.
- Do not edit the files in `../<project>-worktrees/`. The agents work there.
- Commit each change of `.asm` to `main`. The agents use the files of that branch.
- The cost limits are not exact. Also set a limit in your Anthropic and OpenCode accounts.

## If something is wrong

| Problem | Solution |
| --- | --- |
| `Model unavailable` | The account has no credit, or the name in `.asm/models.yml` is wrong. `asm` never uses a different model |
| An agent gets no ticket | The ticket needs the status `ready`, the correct role, no flag and finished dependencies |
| Each ticket fails its tests | Run the test command in the worktree of the agent. If `.venv` or `node_modules` is absent there, stop the squad. Then run `git worktree remove <folder>`, and start the squad again |
| An agent stopped with an error | Press `l` on the agent in the cockpit to read its log |
| A wrong API key | Run `asm login anthropic` again |
| `No current user set` | Run `lpm me "Human Supervisor"` |

## Change the squad

Change these files in the project, then commit them to `main`:

| To change | File |
| --- | --- |
| A model | `.asm/models.yml` |
| Who gets which ticket | `.asm/TEAM.md` |
| The agents and their cost limits | `.asm/squads/team.squad.yml` |
| The instructions and the permissions of an agent | `.asm/session_types/<name>.session.yml` |

To change them for all new projects, change the same files in `squad-kit/files/.asm`.

To learn how a squad works, or to create one without the template, read the [quick start for sessions and squads](squad-quick-start.md).
