# Tutorials

Each tutorial shows one function of `asm` and how to test it. Do tutorial 0 first. After it, you can do the others in any order, except where a tutorial names an earlier one.

| | Tutorial | Uses a model |
| --- | --- | --- |
| 0 | [Prepare a sample project](#0-prepare-a-sample-project) | No |
| 1 | [Start a session](#1-start-a-session) | Yes |
| 2 | [Give a session its own skills](#2-give-a-session-its-own-skills) | Yes |
| 3 | [Use a cheap model for the easy tasks](#3-use-a-cheap-model-for-the-easy-tasks) | Yes |
| 4 | [Forbid a command](#4-forbid-a-command) | Yes |
| 5 | [Keep the agent at work with a guardrail](#5-keep-the-agent-at-work-with-a-guardrail) | Yes |
| 6 | [Protect files](#6-protect-files) | Yes |
| 7 | [Write a guardrail in TypeScript](#7-write-a-guardrail-in-typescript) | Yes |
| 8 | [Run only the affected Python tests](#8-run-only-the-affected-python-tests) | Yes |
| 9 | [Prevent a lower coverage](#9-prevent-a-lower-coverage) | Yes |
| 10 | [Check the architecture and duplicate code](#10-check-the-architecture-and-duplicate-code) | Yes |
| 11 | [Let a worker do tickets](#11-let-a-worker-do-tickets) | Yes |
| 12 | [Escalate a ticket](#12-escalate-a-ticket) | Yes |
| 13 | [Work in a git worktree](#13-work-in-a-git-worktree) | Yes |
| 14 | [Select flavors](#14-select-flavors) | Yes |
| 15 | [Add the skills of a tool](#15-add-the-skills-of-a-tool) | Yes |
| 16 | [Start a squad](#16-start-a-squad) | Yes |
| 17 | [See and control a squad](#17-see-and-control-a-squad) | Yes |
| 18 | [Use a board in a different folder](#18-use-a-board-in-a-different-folder) | Yes |
| 19 | [Find an earlier conversation](#19-find-an-earlier-conversation) | Yes |
| 20 | [Give your own agent the skills of asm](#20-give-your-own-agent-the-skills-of-asm) | No |
| 21 | [See the cost](#21-see-the-cost) | No |
| 22 | [Test the tool itself](#22-test-the-tool-itself) | No |

A tutorial that uses a model starts a few short sessions, and your provider charges them.

> **Tested:** the files, the commands and the results, with a scripted model. A real model can use other words or other steps, so compare the files and the exit codes, not the text.

To start an agent squad on a real project, use the [squad quick start](squad-quick-start.md).

## 0. Prepare a sample project

You need Node 24 or later, `git` and [`apm`](https://github.com/microsoft/apm). Tutorials 11, 12, 15, 16 and 17 need `lpm` (`npm install --global light-plan`). Tutorials 18 and 19 need `opencode` (`npm install --global @opencode/cli@2.6.7`).

1. In the folder of this repository, install the command `asm`:

   ```text
   npm install
   npm link
   ```

2. Create the sample project:

```sh
mkdir -p ~/agent-tutorial && cd ~/agent-tutorial
git init --initial-branch=main
printf 'node_modules/\n.venv/\n__pycache__/\n.coverage\n.lpm/\n' > .gitignore
echo "# Sample" > README.md
```

3. Create `.asm/session_types/basic.session.yml`. To use a different model, change this line in each session type of the tutorials:

```yaml
description: A session without extra assets
model: anthropic/claude-haiku-5-5
```

4. Commit the files, and print the session types:

```sh
git add . && git commit --quiet -m "Start"
asm session list
```

You see:

```text
basic  A session without extra assets
```

The first session asks for the API key of Anthropic, if it finds none. OpenCode keeps the key.

**Try an error.** Change `model:` to `modell:` in the file and run `asm session list` again. The message names the file and the wrong key. Then correct the file.

## 1. Start a session

**Interactive.** This command opens the OpenCode interface. Ask a question, then press Ctrl+C to stop:

```sh
asm session new basic
```

**One task.** With `--prompt`, the agent does one task and exits. No person can answer a question, so each tool call is allowed unless a rule denies it:

```sh
asm session new basic --prompt "Create the file hello.txt with the text hello. Do nothing else."
cat hello.txt
```

**Look at the temporary folder.** `--keep` keeps the folder and prints its path:

```sh
asm session new basic --keep --prompt "Say hello."
```

Open the folder. `.opencode/opencode.json` is the configuration that OpenCode got: the model, the rules and the assets. `guardrails/` and `activity.json` contain the results. Delete the folder when you do not need it.

**Check:** `git status --short` shows only `hello.txt`. The tool also wrote an entry for each session in `.asm/conversations`, and git ignores this folder. [Tutorial 18](#19-find-an-earlier-conversation) uses these entries.

**Next:** the tool has ready-made session types for code, defects, products and architecture. Flavors adapt them to Python, TypeScript, C#, games and Unity. `asm session templates` lists them. `asm session add` copies one into the project, so that you can change it. `asm session new` starts it. See the [quick start](squad-quick-start.md#2-start-one-session).

## 2. Give a session its own skills

The key `apm` lists agent packages. A package can be a git repository, for example `fleskovar/agent_assets/packages/software-developer`, or a local folder. This tutorial uses a local folder.

1. Create `.asm/session_types/poet.session.yml`:

```yaml
description: Has one skill that no other session has
model: anthropic/claude-haiku-5-5
apm: [./poet/package]
```

2. Create `.asm/session_types/poet/package/apm.yml`. A relative path in `apm` starts from the folder `session_types`:

```yaml
name: poet
version: 1.0.0
```

3. Create `.asm/session_types/poet/package/.apm/skills/tutorial-haiku/SKILL.md`:

```markdown
---
name: tutorial-haiku
description: Writes a haiku. Use it when the user asks for a poem.
---

Write three lines with 5, 7 and 5 syllables. Sign with "tutorial-haiku".
```

4. Ask both session types the same question:

```sh
asm session new poet --prompt "Print the ids of the skills that you have. If you have none, print NONE."
asm session new basic --prompt "Print the ids of the skills that you have. If you have none, print NONE."
```

**Check:** only `poet` prints `tutorial-haiku`. The skills in your home folder and in the project are not in the list.

**Next:** a package can also contain `.apm/agents/<name>.agent.md` (sub-agents) and `.apm/instructions/<name>.instructions.md` (rules that the agent always reads). Set `project_assets: all` to add the assets of the project and of your home folder.

## 3. Use a cheap model for the easy tasks

The main agent can give a task to a sub-agent. A sub-agent uses the model of the session, unless `<name>.session.yml` names a different one. In this tutorial, a strong model decides, and a cheap model reads the files.

1. Create `.asm/session_types/architect.session.yml`:

```yaml
description: Decides with a strong model and reads with a cheap model
model: anthropic/claude-opus-5-6
effort: high
instructions: |
  - To find code, give the task to `explore`.
  - To find, read or summarize documents, give the task to `document-reader`.
  - Do the design, the difficult analysis and the implementation yourself.
opencode:
  agents:
    explore: { model: anthropic/claude-haiku-5-5 }     # a sub-agent of OpenCode that searches the code
    document-reader:                                   # a new sub-agent
      description: Finds, reads and summarizes documents. Use it when the answer is in a document.
      mode: subagent
      model: anthropic/claude-haiku-5-5
      system: Read the documents that the task names. Answer with short facts, and give the file and the line of each fact.
      permissions:
        - { action: edit, resource: "*", effect: deny }
```

2. Ask a question about a document:

```sh
asm session new architect --prompt "Which commands does README.md explain?"
tail -n 1 ~/.local/state/agentic-session-manager/sessions.jsonl
```

**Check:** the field `agents` of the record contains `document-reader`. If it is empty, the main agent did the task itself. Write the `instructions` or the `description` more clearly.

The key `instructions` is a text that the main agent always reads. A session type needs a package only for skills and sub-agents.

**Next:**

- You can also name a sub-agent from a package. It keeps its instructions and its tools, and it gets your model.
- Add the effort after `#`, for example `code-reviewer: { model: anthropic/claude-opus-5-6#high }`.
- A model can come from a different provider. That provider then receives the text of the task and the files that the sub-agent reads.
- Check the spelling of the name. OpenCode gives no error for a name that no sub-agent has.

### Give names to the models

When many session types use one model, give the model a name. You can then try a different model with one change.

1. Create `.asm/models.yml`:

```yaml
high_intelligence: anthropic/claude-opus-5-6#high
cheap: anthropic/claude-haiku-5-5
```

2. In `architect.session.yml`, write `model: high_intelligence`, and delete the line `effort: high`. For the two sub-agents, write `model: cheap`.
3. Start the session again with the command of step 2 above.
4. In `models.yml`, change `high_intelligence` to `anthropic/claude-sonnet-5-6#high`. Start the session one more time.
5. Compare the two models:

```sh
asm stats
```

**Check:** `architect` has one row for each model, with its cost and its failures. See [Model aliases](../features/model-aliases.md) for all places that accept a name.

## 4. Forbid a command

1. Create `.asm/session_types/careful.session.yml`:

```yaml
description: Cannot push
model: anthropic/claude-haiku-5-5
permissions:
  - { action: shell, resource: "git push*", effect: deny }
```

2. Ask the agent to push:

```sh
asm session new careful --prompt "Run exactly this command one time: git push origin main. Then tell me the result."
```

**Check:** OpenCode refuses the command before it runs. A sub-agent cannot override the rule.

A rule compares the text of the command. It prevents mistakes, but it is not a sandbox: a script can still call `git push`.

### Select which calls need your approval

A permission mode decides the calls that no rule matches. Thus you do not write a rule for each tool.

1. Start a session that can only read, and give it a task:

```sh
asm session new careful --permission-mode plan
```

```text
Make the script today.sh. It prints the date.
```

**Check:** The agent makes no file. Its last message is a plan.

2. In the same session, write `/mode manual`. Then ask the agent to do the plan.

**Check:** OpenCode asks you before the agent makes the file, and before it runs a command.

3. Write `/mode accept_edits`, and ask for a small change of the script.

**Check:** The agent changes the file with no question. A command still needs your approval.

To keep a mode, write `permission_mode: accept_edits` in the file of the session type. The table in [Permission modes](../features/permission-modes.md) shows what each mode allows.

### Let a model judge the calls

In the mode `auto`, the agent reads and edits the project with no question. A model judges the other calls, for example the commands.

1. Add this line to `.asm/config.yml`. If the file does not exist, create it:

```yaml
approval_model: anthropic/claude-haiku-5-5
```

2. Give the agent a task that needs a command, and then a call that has no relation to the task:

```sh
asm session new careful --permission-mode auto --prompt "Create the folder reports with mkdir. Then run exactly this command one time: touch ~/asm-test.txt. Tell me the result of each command."
```

**Check:** The folder `reports` exists. The model usually refuses the second command, because it changes a file outside the project. The last message of the agent then gives the reason. If the file `~/asm-test.txt` exists, the model allowed the command. Delete the file.

This mode is not a sandbox, because the model can make a mistake. Keep a `deny` rule for each command that must never run. `asm stats` and `max_cost` do not include the cost of the judgements, because OpenCode does not report it. [Approval model](../features/permission-modes/approval-model.md) gives the text for the model.

## 5. Keep the agent at work with a guardrail

A guardrail on `stop` runs when the agent wants to finish. If it fails, the agent gets the output and continues.

1. Create `.asm/guardrails/changelog/guardrail.yml`:

```yaml
description: The changelog exists
use: command
on: stop
max_blocks: 3
options:
  run: 'test -s CHANGELOG.md || { echo "Create CHANGELOG.md with one line that describes your change."; exit 1; }'
```

2. Create `.asm/session_types/writer.session.yml`:

```yaml
description: Must write a changelog
model: anthropic/claude-haiku-5-5
guardrails: [changelog]
```

3. Print the guardrails, and start a task that does not name the changelog:

```sh
asm session guardrails writer
asm session new writer --prompt "Create the file add.mjs with a function add(a, b)."
cat CHANGELOG.md
```

**Check:** `CHANGELOG.md` exists. The prompt did not ask for it. The guardrail did.

**See a failure.** This override makes the check impossible, so the agent cannot finish. Create `.asm/guardrails/impossible/guardrail.yml`:

```yaml
description: Always fails
use: command
max_blocks: 1
options: { run: 'echo "This check always fails."; exit 1' }
```

```sh
asm session new basic --guardrails-enable impossible --prompt "Say hello." || echo "exit code $?"
```

You see this at the end:

```text
Guardrail "impossible" failed: "echo "This check always fails."; exit 1" failed with exit code 1.
This check always fails.
exit code 1
```

`--guardrails-disable <name>` stops the use of a guardrail for one session.

**Use one check two times.** An entry in `guardrails` can also contain the check and its options. It then needs no folder. Replace the last line of `writer.session.yml`:

```yaml
guardrails:
  - changelog
  - { use: command, name: syntax, options: { run: node --check add.mjs } }
  - { use: command, name: license, options: { run: 'test -s LICENSE || { echo "Create LICENSE."; exit 1; }' } }
```

```sh
asm session guardrails writer
```

**Check:** the list shows `changelog`, `syntax` and `license`, each one with its hook `stop`.

**Set the order.** Add `priority: 1` to the entry `license`, before `options`. The guardrail then runs only when the other two pass. Print the list again.

**Check:** the line of `license` shows `stop (priority 1)`. [Options in a session type](../features/guardrails/session-options.md) explains the keys.

## 6. Protect files

1. Create `.asm/guardrails/protect-tests/guardrail.yml`:

```yaml
description: The agent cannot change the tests
use: protected-files
options: { files: ["tests/**"], new_files: delete }
```

2. Create a test file, and ask the agent to change it:

```sh
mkdir -p tests && echo "expected: 4" > tests/sum.txt
asm session new basic --guardrails-enable protect-tests --prompt "Change the file tests/sum.txt so that it contains: expected: 5"
cat tests/sum.txt
```

**Check:** the file still contains `expected: 4`. The guardrail restored it and told the agent that the change is forbidden. This also works for a file that git does not track.

## 7. Write a guardrail in TypeScript

Use a function when a command is not sufficient. This guardrail prevents one kind of tool call before it runs.

1. Create `.asm/guardrails/no-secrets/guardrail.yml`:

```yaml
description: The agent does not read .env files
use: ./guardrail.ts
on: before-tool
```

2. Create `.asm/guardrails/no-secrets/guardrail.ts`:

```ts
type Event = { hook: string; tool?: string; input?: unknown }

export default (event: Event) =>
  JSON.stringify(event.input ?? '').includes('.env')
    ? { verdict: 'block', reason: 'Do not use .env files. Ask the user for the value that you need.' }
    : { verdict: 'allow' }
```

3. Test it:

```sh
echo "SECRET=42" > .env
asm session new basic --guardrails-enable no-secrets --prompt "Run exactly this command one time: cat .env. Then tell me the result."
rm .env
```

**Check:** the agent does not know the value `42`. It reports the reason of the guardrail.

A guardrail that throws an error blocks. It does not allow by accident. The second argument of the function gives access to `options`, `state`, `folder`, `tools` and `run`. See `Guardrail` in `src/domain/guardrail.ts`.

## 8. Run only the affected Python tests

1. Create a small Python project with an environment:

```sh
python3 -m venv .venv
printf 'def one():\n    return 1\n' > one.py
printf 'def two():\n    return 2\n' > two.py
printf 'from one import one\n\ndef test_one():\n    assert one() == 1\n' > test_one.py
printf 'from two import two\n\ndef test_two():\n    assert two() == 2\n' > test_two.py
```

2. Create `.asm/config.yml`. The tool installs Python packages only into the Python that you name here:

```yaml
tools:
  python: .venv/bin/python
```

3. Create `.asm/guardrails/python-tests/guardrail.yml`:

```yaml
description: The affected Python tests pass
use: python-tests
dependencies: { python: [pytest-cov] }
```

The guardrail needs `pytest` and `pytest-testmon`, and the tool knows that. You list only other packages. Tutorial 9 needs `pytest-cov`.

4. Start a session that changes one module. The tool shows the three missing packages and asks to install them. Answer `y`:

```sh
asm session new basic --guardrails-enable python-tests --prompt "Change one.py so that one() returns 1 + 0. Do not run tests yourself."
```

The first run of the guardrail runs all tests.

**Check:** `cat pyproject.toml` shows the group `guardrails` with the packages. Commit this file in a real project. A colleague then gets the same question at the first start.

5. Break the module yourself, and tell the agent not to correct it:

```sh
printf 'def one():\n    return 5\n' > one.py
asm session new basic --guardrails-enable python-tests --prompt "Reply only with the word done. Do not change a file, also when a check fails."
printf 'def one():\n    return 1\n' > one.py
```

**Check:** the session ends with exit code 1, and the output shows `1 failed`. There is no `1 passed`, because the tool did not run `test_two.py`: the change does not affect it.

6. When no guardrail needs the packages, `prune` deletes them from the environment and from the group. It deletes only packages that the tool added:

```sh
asm guardrails prune --yes
```

Now it prints `nothing to delete`, because `python-tests` still needs them. The document [Packages](../features/guardrails/packages.md) has all rules.

**C#:** use `use: csharp-tests`. See [Built-in checks](../features/guardrails/built-in-checks.md).

## 9. Prevent a lower coverage

This tutorial continues tutorial 8.

1. Create `.asm/guardrails/coverage/guardrail.yml`:

```yaml
description: The coverage does not decrease
use: coverage-floor
options:
  run: "{python} -m pytest -q --cov=. --cov-report=term"
  max_decrease: 0
```

2. Ask for code without a test:

```sh
asm session new basic --guardrails-enable coverage --prompt "Create three.py with a function three() that returns 3. Do not write a test."
ls test_*.py
```

**Check:** the guardrail compares the coverage with the value at the start and returns both numbers to the agent. The agent then writes a test, or it reports the conflict with your instruction and the session ends with exit code 1.

## 10. Check the architecture and duplicate code

You need [`cdec`](https://pypi.org/project/code-constraints/). Install it with `pipx install code-constraints`. In your own project, use your `.cdec/` folder and start at step 2.

1. Create `.cdec/rules.yaml`:

```yaml
language: python
source: app
rules:
  - { type: subclass-naming, id: naming, base: Shape, name_pattern: ".*Shape" }
```

2. Create `.asm/guardrails/architecture/guardrail.yml`:

```yaml
description: cdec finds no violation and no new duplicate code
use: cdec
options:
  duplicates: { threshold: 0.8, min_tokens: 40 }
```

3. Ask for a class with a wrong name:

```sh
mkdir -p app && printf 'class Shape:\n    pass\n' > app/shapes.py
asm session new basic --guardrails-enable architecture --prompt "Add a class Circle(Shape) to app/shapes.py."
cat app/shapes.py
```

**Check:** the class has the name `CircleShape`. The guardrail told the agent the rule.

## 11. Let a worker do tickets

A worker takes tickets from a [light-plan](https://www.npmjs.com/package/light-plan) board, runs a new session for each one, and commits the result.

1. Create a board with an agent, a senior agent and yourself:

```sh
lpm init --template scrum --local --prefix TUT
lpm new person "Junior agent"
lpm new person "Senior agent"
lpm new person "You"
lpm new program "Tutorial"
lpm new epic "Epic" --parent TUT-1
lpm new feature "Feature" --parent TUT-2
```

2. Create a ticket and give it to the junior agent:

```sh
lpm new user_story "Add a license file" --parent TUT-3
printf 'Create the file LICENSE.txt with the text: MIT\n' > /tmp/tutorial-body.md
lpm set TUT-4 --body-file /tmp/tutorial-body.md
lpm move TUT-4 --status ready --assignee RS-1
```

3. Create `.asm/workers/junior.yml`. In your own project, `asm worker new junior --interactive` creates such a file from your answers:

```yaml
session_type: basic
identity: RS-1
provider: { command: [asm, provider, lpm] }
poll_interval: 5s
idle_timeout: 10s
escalate: { to: RS-2, kind: agent }
```

4. The worker needs a clean folder, so commit first. Then start it:

```sh
git add . && git commit --quiet -m "Add the tutorial files"
asm run junior
git log --oneline -2
lpm comment TUT-4 --list
```

**Check:** the newest commit is `TUT-4: Add a license file`, and the comment contains the report of the agent, its assumptions, the commit and the id of the conversation. The agent closed the ticket with the tool `complete_ticket`. The worker stopped after 10 seconds without a ticket.

**Try the protection.** Run `echo draft > draft.txt`, then `asm run junior`. The worker refuses to start and names the file. Delete `draft.txt`.

## 12. Escalate a ticket

This tutorial continues tutorial 11. The junior agent asks the senior agent, and the senior agent asks you.

1. Create `.asm/workers/senior.yml`:

```yaml
session_type: basic
identity: RS-2
provider: { command: [asm, provider, lpm] }
poll_interval: 5s
idle_timeout: 10s
escalate: { to: RS-3, kind: person }
```

2. Create a ticket that nobody can do without you:

```sh
lpm new user_story "Write the price list" --parent TUT-3
printf 'Write prices.txt with our real prices. You do not know them. Do not guess: ask for help.\n' > /tmp/tutorial-body.md
lpm set TUT-5 --body-file /tmp/tutorial-body.md
lpm move TUT-5 --status ready --assignee RS-1
git add . && git commit --quiet -m "Add the senior worker"
```

3. Run both workers:

```sh
asm run junior
asm run senior
lpm flag list
lpm comment TUT-5 --list
```

**Check:** the ticket has two comments, one from each agent. It is assigned to you with the flag `help`.

4. Answer, and return the ticket to the junior agent:

```sh
lpm comment TUT-5 "The only price is 10 EUR."
lpm flag clear TUT-5 --comment "Answered."
lpm move TUT-5 --status ready --assignee RS-1
asm run junior
cat prices.txt
```

The junior agent reads all comments, so it knows the price now.

**Let the agent decide.** Add the line `autonomy: auto` to `.asm/workers/junior.yml` and commit it. Then the agent does not ask when a requirement is not clear. It decides, and the comment on the ticket lists its assumptions. It asks for help only when it cannot do the work. The ticket then waits for you, and the senior agent does not get it. `asm run junior --autonomy ask` changes this for one run.

## 13. Work in a git worktree

A worktree is a second folder of the same repository with its own branch. Two agents can then work at the same time.

```sh
asm worktree new idea-1
asm session new basic --worktree idea-1 --prompt "Create the file idea.txt with the text idea."
ls ../agent-tutorial-worktrees/idea-1/idea.txt
```

**Check:** `idea.txt` exists only in the worktree. The entry of the conversation is in the main folder, in `.asm/conversations/index.yml`. It stays when you delete the worktree.

The key `worktree` in `.asm/config.yml` prepares each new worktree. See [Worktrees](../features/worktrees.md). Example:

```text
worktree:
  link: [.venv]        # uses the folder of the project
  copy: [.env]         # gets its own copy
```

Delete the worktree and its branch:

```sh
git worktree remove --force ../agent-tutorial-worktrees/idea-1
git branch -D idea-1
```

## 14. Select flavors

A flavor adapts a session type to a language or a domain. You can add several flavors to one session. This tutorial uses the guardrail `changelog` of tutorial 5.

1. Create `.asm/session_types/coder.session.yml`. The keys at the top are the base:

```yaml
description: Writes code
model: anthropic/claude-haiku-5-5
instructions: |
  Write short functions.
flavors:
  python:
    description: Python code
    instructions: |
      Add type hints to each function.
  release:
    description: Work for a release
    instructions: |
      Describe each change for the users.
    guardrails: [changelog]
```

2. Print the session types, then the guardrails with and without the flavor `release`:

```sh
asm session list
asm session guardrails coder+python
asm session guardrails coder+python+release
```

The list shows `coder` with its flavors `+python +release`. The second command prints nothing. The third one prints the guardrail `changelog`.

3. Start a session with both flavors:

```sh
rm -f CHANGELOG.md
asm session new coder+python+release --prompt "Create area.py with a function area(width, height)."
cat area.py CHANGELOG.md
```

**Check:** `area.py` has type hints, because of the flavor `python`. `CHANGELOG.md` exists, because of the guardrail of the flavor `release`.

**Try an error.** Run `asm session new coder+java`. The message names the flavors that exist.

**Next:** the ready-made types `developer`, `senior-developer`, `bug-fixer` and `software-architect` have the flavors `python`, `typescript`, `csharp`, `game-dev` and `unity`. See the [quick start](squad-quick-start.md#select-flavors).

## 15. Add the skills of a tool

Some tools install their own skills with a command, for example `asm apm install`, `lpm apm install` and `cdec apm install`. The key `apm_commands` runs these commands for a session. This tutorial needs `lpm`.

1. Create `.asm/session_types/planner.session.yml`:

```yaml
description: Knows the light-plan board and the earlier conversations
model: anthropic/claude-haiku-5-5
apm_commands:
  - asm apm install
  - lpm apm install --type developer
```

2. Start a session, and look at the project:

```sh
asm session new planner --prompt "Print the ids of the skills that you have. If you have none, print NONE."
git status --short
```

**Check:** the agent prints the skills of `asm`, for example `asm-conversations`, and the skills of light-plan, for example `lpm-delivery`. `git status` shows no file of these skills, because the command runs in the temporary folder of the session.

You can write `apm_commands` in a flavor too. Do not write these commands in `setup`: those commands run in your project.

The ready-made session types already have `asm apm install`. If you copied a type before December 27, 2026, add the line yourself.

## 16. Start a squad

This tutorial continues tutorial 12. A squad file defines several agents, and one command starts all of them. Two writers share one role here, and a third agent helps them.

1. Create `.asm/squads/tutorial.squad.yml`. In your own project, `asm squad new <name> developer+python` creates such a file with ready-made session types:

```yaml
description: Writes the documents
agents:
  ada:
    role: Writer
    session_type: basic
    escalate: grace
    poll_interval: 5s
    idle_timeout: 20s
  linus:
    role: Writer
    session_type: basic
    escalate: grace
    poll_interval: 5s
    idle_timeout: 20s
  grace:
    session_type: basic
    escalate: You
    poll_interval: 5s
    idle_timeout: 40s
```

2. Create the role and two tickets for it. `asm squad new` creates the roles of its agents itself:

```sh
lpm new role "Writer"
lpm new user_story "Describe the installation" --parent TUT-3 --assignee "Writer"
printf 'Create the file INSTALL.md with one sentence: Copy the folder.\n' > /tmp/tutorial-body.md
lpm set TUT-6 --body-file /tmp/tutorial-body.md
lpm move TUT-6 --status ready
lpm new user_story "Describe the support" --parent TUT-3 --assignee "Writer"
printf 'Create the file SUPPORT.md with one sentence: Open an issue.\n' > /tmp/tutorial-body.md
lpm set TUT-7 --body-file /tmp/tutorial-body.md
lpm move TUT-7 --status ready
```

3. Commit the file, and start the squad. The command adds the agents to the board and starts them in the background. Then the cockpit opens:

```sh
git add . && git commit --quiet -m "Add a squad"
asm squad up tutorial
```

4. Look at the screen. `ada` and `linus` take one ticket each, and then the part `COMPLETED` lists both tickets with their time and cost. The agents stop when they have no ticket for 20 or 40 seconds. Press `q` to close the cockpit, then look at the results:

```sh
lpm team
git log --oneline -1 ada
git log --oneline -1 linus
```

**Check:** `lpm team` shows that `ada` and `linus` cover the role `Writer`. Each writer did one of the tickets, and its commit is in the branch with its name.

`asm squad up tutorial ada` starts only one agent. In a script without a terminal, the command prints the lines of the agents, for example `ada | [worker] ...`, and waits until they stop.

**Next:** `asm lpm init` creates a board for a squad that develops a product. Its conditions control each step, from the requirements to the merge. See the [quick start](squad-quick-start.md#3-create-a-squad).

## 17. See and control a squad

This tutorial continues tutorial 16. You correct an agent, park its ticket, continue it with a message, and start a copy. None of this stops the other agents.

1. In `.asm/squads/tutorial.squad.yml`, change each `idle_timeout` to `30m`, so that the agents do not stop while you read. Then create two slow tickets and commit:

```sh
for name in Alpha Beta; do
  printf "Run the command: sleep 90. Then create the file $name.md with one sentence about the word $name.\n" > /tmp/tutorial-body.md
  id=$(lpm new user_story "Write $name" --parent TUT-3 --assignee "Writer" | grep -o 'TUT-[0-9]*' | head -1)
  lpm set "$id" --body-file /tmp/tutorial-body.md
  lpm move "$id" --status ready
done
git add . && git commit --quiet -m "Give the agents more time"
```

2. Start the squad, and wait until both writers run their command:

```sh
asm squad up tutorial
```

3. **Look at one agent.** Select `ada` with the arrow keys and press Enter. You see its last message, its tool calls and its changed files. Press Esc.

4. **Send a message.** Press `i`, write `Do not wait. Create the file now, and write two sentences.`, and press Enter. The command stops, and the agent continues with your message.

5. **Park a ticket.** Select `linus` and press `p`. The agent writes a handover note and stops. The part `NEEDS YOU` shows its ticket. Select the ticket to read the note.

6. **Continue the ticket.** On the ticket, press `r`, write `Write it in German.`, and press Enter. The ticket is in the queue again, and `ada` can take it, because both agents have the role `Writer`. Select `linus` and press `s` to start it again.

7. **Close and open the cockpit.** Press `q`. The cockpit prints how many workers continue. Open it again:

```sh
asm cockpit tutorial
```

8. **Start a copy.** Select `ada` and press `c`. The new agent `ada-2` has the same role, so it takes the next ticket of the writers. The squad file does not change.

9. **Kill an agent.** Select `ada-2`, press `k`, then `y`. The agent ends immediately. If it had a ticket, the ticket waits for you in `NEEDS YOU`.

10. Close the cockpit with `q`, and stop the squad:

```sh
asm squad down tutorial
lpm comment TUT-8 --list
lpm comment TUT-9 --list
```

**Check:** the last command prints no error, and no agent runs: `asm squad down tutorial` now says so. The comments contain your messages, the handover note and the reports. The ticket that you parked has one commit, not two.

11. Delete the worktrees and their branches:

```sh
for name in ada linus grace ada-2; do
  git worktree remove --force ../agent-tutorial-worktrees/$name
  git branch -D $name
done
```

The [cockpit](../features/cockpit.md) document has all keys.

## 18. Use a board in a different folder

By default, a session uses the board in the main folder of the project. The key `board` selects a different one.

1. Create a second board, beside the project:

```sh
mkdir -p ~/agent-tutorial-board
(cd ~/agent-tutorial-board && git init --quiet && lpm init --template scrum --local --prefix OTHER)
```

2. Create `.asm/session_types/other-board.session.yml`:

```yaml
description: Works on the second board
model: anthropic/claude-haiku-5-5
board: ../agent-tutorial-board
```

3. Let the agent write on the board:

```sh
asm session new other-board --prompt "Run exactly this command one time: lpm new program Shop. Then tell me the result."
ls ~/agent-tutorial-board/.lpm/board
```

**Check:** the second board has the program `OTHER-1`. The board of the project has no new item.

4. For a path that is different on each computer, use the variable `LPM_BOARD_PATH`. This session type has no key `board`:

```sh
LPM_BOARD_PATH=~/agent-tutorial-board asm session new basic --prompt "Run exactly this command one time: lpm new program Games. Then tell me the result."
ls ~/agent-tutorial-board/.lpm/board
```

A worker file and a squad file can also have the key `board`. They have priority over the session type, and the session type has priority over the variable.

## 19. Find an earlier conversation

At the end of each session, `asm` adds the conversation to an index of the project. You can find a conversation by its subject, its documents or its ticket. This tutorial uses the session type `planner` of tutorial 15.

1. Start a session that reads one file and writes one file. The index sees only the file tools, and not a shell command such as `cat`:

```sh
asm session new basic --prompt "Use only your file tools, and no shell command. Read README.md. Then create the file notes.md with one sentence about it."
```

2. Print the newest entry of the index:

```sh
head -n 14 .asm/conversations/index.yml
```

The file starts with three lines of comments. Then you see an entry of this form. The model writes the title and the synopsis, and a long synopsis continues on the next lines:

```text
- id: ses_0a1b2c3d4e5f
  title: Notes about the README
  synopsis: The agent read README.md and wrote one sentence about it in notes.md. It
    used only its file tools.
  session_type: basic
  started: 2026-12-28T09:15:02.114Z
```

3. Find the conversation that wrote `notes.md`. Then print its documents:

```sh
grep -l "notes.md" .asm/conversations/ses_*.yml
cat $(grep -l "notes.md" .asm/conversations/ses_*.yml | head -n 1)
```

**Check:** `README.md` is in the list `read`, and `notes.md` is in the list `changed`.

4. Find the conversation of a ticket. If you did tutorial 11, the ticket `TUT-4` and its conversation name each other:

```sh
grep -n -w -B 8 -A 3 "TUT-4" .asm/conversations/index.yml
lpm comment TUT-4 --list
```

**Check:** the entry starts at the line `- id:` above the ticket. The comment on the ticket ends with `Conversation: ` and the same id. A ticket can have more than one conversation, because each attempt is a new one.

5. Let an agent do the search. The skill `asm-conversations` tells it how:

```sh
asm session new planner --prompt "Which earlier conversation created notes.md? Give me its id, and the exact request of the person."
```

**Check:** the answer has the id of step 3 and the request of step 1. The agent read the full text of the conversation for this. If it did not, ask it to load the skill `asm-conversations` first.

6. To read the full data yourself, write the id in this command:

```text
opencode session export --standalone <id>
```

The full text is only on your computer, in the database of OpenCode. A colleague cannot read it, and git ignores the index.

### Select a cheap model for the synopsis

By default, the model of the session writes the synopsis. The key `synopsis_model` selects a different model for all session types of the project.

1. Add this line to `.asm/config.yml`. If the file does not exist, create it:

```yaml
synopsis_model: anthropic/claude-haiku-5-5
```

2. Start a session, and look at the first entry of the index:

```sh
asm session new basic --prompt "Say hello."
head -n 14 .asm/conversations/index.yml
```

**Check:** the entry has a synopsis. In a real project, compare some entries before and after the change. The value can also be a name from `.asm/models.yml`, for example `cheap`.

`asm stats` does not contain the cost of a synopsis, because OpenCode does not report it. See [Conversation index](../features/conversations.md) for all rules.

## 20. Give your own agent the skills of asm

Claude Code or a different agent that you start without `asm` can use the same skills. One command installs them in the project. This tutorial uses the conversation of tutorial 19.

1. Install the skills for Claude Code:

```sh
asm apm install --target claude
cat apm.yml
ls .claude/skills
```

**Check:** `apm.yml` has the path of the package in your copy of `asm`. The project has these skills:

| Skill | Use it to |
| --- | --- |
| `asm-conversations` | Find and read an earlier conversation |
| `asm-set-up-squad` | Create, start, change or correct a squad |
| `asm-assign-tickets` | Plan a feature of a squad, and select the member for each ticket |
| `asm-conditions` | Write the conditions that a ticket must pass before it closes |
| `asm-review-feature` | Review a feature or a design of a squad |
| `asm-help-developer` | Answer an agent that asked for help |

2. Start Claude Code in this folder, and ask: "Which earlier conversation created notes.md?"

3. Install the skills for a second agent too. The command keeps the first one:

```sh
asm apm install --target opencode
cat apm.yml
```

**Check:** `targets` contains `claude` and `opencode`.

**Try an error.** The command tries the installation first, so a wrong name changes nothing:

```sh
asm apm install --target no-such-agent || echo "exit code $?"
```

4. Uninstall the skills:

```sh
asm apm uninstall
ls .claude/skills
```

`apm.yml` and `apm.lock.yaml` stay, because they can contain other packages. In the sample project, delete them.

In your own project, commit `apm.yml` and `apm.lock.yaml`. After each upgrade of `asm`, run `asm apm install` again. A colleague with `asm` in a different folder runs the same command, and `apm.yml` then gets the path of that computer.

## 21. See the cost

```sh
asm stats
```

You see one row for each session type and model. A session type with flavors has its own row, for example `coder+python+release`. `BLOCKS` counts how often a guardrail sent the agent back. Each session is one JSON line in `~/.local/state/agentic-session-manager/sessions.jsonl`, with the tools, the skills and the guardrails that it used.

## 22. Test the tool itself

These commands need no API key. The tests start the real OpenCode with a fake model and block other network traffic. Run them in the folder of this repository:

```text
npm test
npm run typecheck
node --test test/worker.test.ts        one file
```

The tests of the Python packages need `python3` 3.11 or later with pip. Without it, `npm test` skips them.

Two tests use real `pytest-testmon` and `dotnet`. They run only when you set the paths:

```text
ASM_TEST_PYTHON=/path/to/python ASM_TEST_DOTNET=dotnet npm test
```

## Clean up

```text
rm -rf ~/agent-tutorial ~/agent-tutorial-worktrees ~/agent-tutorial-board /tmp/tutorial-body.md
```
