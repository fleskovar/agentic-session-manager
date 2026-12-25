# Quick start: a squad of agents

This guide sets up a squad that develops a project:

| Member | Model | Work |
| --- | --- | --- |
| Developer agents (2 or more) | A fast model | Each one takes a ticket, writes the code in its own worktree, and gets a pull request |
| Lead agent | A more advanced model | Reviews each pull request, merges it or returns it, and creates tickets for the next steps |
| You | - | Write the first tickets, and answer the questions that the lead cannot answer |

The members do not send messages to each other. They talk through the tickets of a [light-plan](https://www.npmjs.com/package/light-plan) board (`lpm`): the assignee shows who has the next step, and the comments contain the history.

```text
            you: lpm new user_story ... --assignee RS-2
                              |
                              v
   +-----------------> developer agent (RS-2) ----+
   |                     code, tests, commit      | provider: push, open pull request
   |                                              v
   | not merged:        lead agent (RS-3) reviews the pull request
   | ticket returns       |            |            |
   +----------------------+            |            +--> ask_for_help: you (RS-1), flag "help"
                                       v
                       merged: ticket is done, dependent tickets start
```

**What the tool does, and what you add.** `agent` contains the worker loop, the worktrees, the guardrails and the `lpm` provider. It does not contain pull requests: a worker makes local commits and never pushes. Step 5 adds a small provider script for that. You do not change the tool, because a worker accepts any provider command.

> **Tested:** the files and the commands of steps 2 to 9, except `gh pr list` and `git pull` in step 9. The test used a scripted model, a local git repository as the remote, and a stand-in for `gh`.
>
> **Not tested:** a real model, real pull requests on GitHub, and the section "Choices". Do the first run on a test repository, and look at it while it works.

## 1. Install the tools

You need Node 24 or later, `git`, and:

| Tool | Command |
| --- | --- |
| `agent` | In the folder of this repository: `npm install`, then `npm link` |
| `lpm` | `npm install --global light-plan` |
| `apm` | See <https://github.com/microsoft/apm> |
| `gh` | See <https://cli.github.com>. Then run `gh auth login` |

Give the squad access to the models. For Anthropic, set `ANTHROPIC_API_KEY` in each terminal that starts a worker.

## 2. Prepare the project

Start in the folder of your project. It needs a branch `main`, a remote `origin` on GitHub, and a test command that passes. This guide uses `npm test`.

Create the board and the members:

```sh
lpm init --template scrum --local --prefix APP
lpm new person "You"
lpm new person "Developer agents" --capacity 2
lpm new person "Lead agent"
```

`lpm` numbers the members in this order: you are `RS-1`, the developer agents are `RS-2`, and the lead agent is `RS-3`. The files below use these ids. `lpm team` shows them.

All developer agents use one id. Two workers with the same id never get the same ticket.

## 3. Create the developer

Create `.agent_sessions/session_types/developer/session.yml`:

```yaml
description: Implements one ticket with tests
model: anthropic/claude-sonnet-5-6
apm:
  - fleskovar/agent_assets/packages/software-developer
permissions:
  - { action: shell, resource: "git push*", effect: deny }
  - { action: shell, resource: "gh *", effect: deny }
guardrails: [tests]
```

`apm` lists the packages with the skills and the sub-agents of the developer. Use your own packages, or delete the key.

Create `.agent_sessions/guardrails/tests/guardrail.yml`. The developer cannot finish while the tests fail:

```yaml
description: All tests pass
use: command
options: { run: npm test }
```

Create `.agent_sessions/workers/developer.yml`:

```yaml
session_type: developer
identity: RS-2
provider:
  command: [node, .agent_sessions/providers/pull-requests.mjs, developer]
  options: { reviewer: RS-3 }
idle_timeout: 8h
ticket_timeout: 60m
escalate: { to: RS-3, kind: agent }   # the lead helps when the developer cannot finish
```

## 4. Create the lead

The lead uses a more advanced model. It has no edit tool, so it cannot correct the code of a developer itself.

Create `.agent_sessions/session_types/lead/session.yml`:

```yaml
description: Reviews pull requests and plans the next steps
model: anthropic/claude-opus-5-6
effort: high
apm:
  - ./package
permissions:
  - { action: edit, resource: "*", effect: deny }
  - { action: shell, resource: "git push*", effect: deny }
guardrails: [read-only]
```

The entry `./package` is a local package with the instructions of the lead. Create `.agent_sessions/session_types/lead/package/apm.yml`:

```yaml
name: lead
version: 1.0.0
```

Create `.agent_sessions/session_types/lead/package/.apm/instructions/lead.instructions.md`:

```markdown
---
description: How the lead reviews and plans
applyTo: "**"
---

You are the lead of a squad of developer agents. You never change files.

## When the ticket has a pull request

The current folder contains the code of the pull request.

1. Read the ticket and all its comments. Read the change with `gh pr diff <branch>`.
2. Compare the change with each acceptance criterion. Run the tests.
3. Check that the documentation describes the new behaviour. Missing documentation is a reason to refuse.
4. If the change is correct, merge it: `gh pr merge <branch> --squash`.
5. If the change is not correct, do not merge it. Write each problem in your last message, with the file and the expected behaviour. The ticket returns to the developers with this message.

## When the ticket has no pull request

A developer agent could not finish. Read the comments and the branch that they name. Write in your last message what the developer must do. The ticket returns to the developers with this message.

If the ticket needs no change, call `ask_for_help` with the reason. Only a person can close a ticket without a pull request.

## Next steps

After a merge, decide if the project needs more work: a missing test, a document, a defect outside the ticket. Search the board first. Then create one ticket for each item:

1. Write the body to a file in the folder of `mktemp -d`, not in the project.
2. `lpm new user_story "<title>" --parent <feature id>`
3. `lpm set <new id> --body-file <file>`
4. `lpm move <new id> --status ready --assignee RS-2`

## When to ask for help

Call `ask_for_help` when a requirement is not clear, when a change is a risk for data or security, or when a ticket came back to you 3 times. A person then gets the ticket.
```

Create `.agent_sessions/guardrails/read-only/guardrail.yml`:

```yaml
description: The lead changed no file
use: command
options: { run: 'test -z "$(git status --porcelain)" || { git status --short; echo "Restore these files."; exit 1; }' }
```

Create `.agent_sessions/workers/lead.yml`:

```yaml
session_type: lead
identity: RS-3
provider:
  command: [node, .agent_sessions/providers/pull-requests.mjs, lead]
  options: { developers: RS-2 }
idle_timeout: 8h
ticket_timeout: 30m
escalate: { to: RS-1, kind: person }   # you
```

## 5. Add the pull requests

This script stands between the worker and the `lpm` provider. It adds the git and GitHub steps at three moments:

| Moment | Developer | Lead |
| --- | --- | --- |
| `next`: the worker gets a ticket | Puts the worktree on the newest `main`, plus the work of an earlier pull request | Puts the worktree on the code of the pull request |
| `complete`: the guardrails passed | Pushes the commit, opens or updates the pull request, and gives the ticket to the lead | Pull request merged: closes the ticket. Not merged: returns it to the developers |
| `fail`: a guardrail failed, a timeout, or `ask_for_help` | Passes the ticket on, as `escalate` says | The same |

A ticket is not "done" before the merge. Thus a ticket that depends on it does not start without its code.

Create `.agent_sessions/providers/pull-requests.mjs`:

```js
// Adds pull requests to the lpm provider.
// Usage: WORKTREE=<name> node pull-requests.mjs <developer|lead> <next|complete|fail>
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'

const [role, operation] = process.argv.slice(2)
const { options, ...input } = JSON.parse(readFileSync(0, 'utf8'))
const branchOf = (ticket) => `ticket/${ticket}`

const run = (program, args, stdin = '') =>
  execFileSync(program, args, { input: stdin, encoding: 'utf8', stdio: ['pipe', 'pipe', 'inherit'] }).trim()
const succeeds = (program, args) => {
  try { execFileSync(program, args, { stdio: 'ignore' }); return true } catch { return false }
}
const lpm = (name, data) => JSON.parse(run('agent', ['provider', 'lpm', name], JSON.stringify({ identity: input.identity, options: {}, ...data })))

function worktree() {
  const paths = run('git', ['worktree', 'list', '--porcelain']).match(/(?<=^worktree ).+$/gm)
  const path = paths.find((item) => item.endsWith(`/${process.env.WORKTREE}`))
  if (!path) throw new Error('Set WORKTREE to the name that you use with --worktree.')
  return path
}

function next() {
  const folder = worktree()
  const git = (...args) => run('git', ['-C', folder, ...args])
  git('fetch', '--quiet', '--prune', 'origin')
  const { ticket } = lpm('next')
  if (!ticket) return { ticket }
  try {
    const branch = branchOf(ticket.id)
    const hasBranch = succeeds('git', ['-C', folder, 'rev-parse', '--verify', `origin/${branch}`])
    if (role === 'lead') {
      git('switch', '--quiet', '--detach', hasBranch ? `origin/${branch}` : 'origin/main')
      ticket.prompt += hasBranch ? `\n\nReview the pull request of the branch \`${branch}\`.` : '\n\nThis ticket has no pull request.'
    } else {
      git('switch', '--quiet', '--detach', 'origin/main')
      if (hasBranch) ticket.prompt += continueEarlierWork(folder, git, branch)
    }
    return { ticket }
  } catch (error) {
    lpm('fail', { ticket: ticket.id, action: 'retry', message: `The worktree is not ready. ${error.message}`, report: '' })
    throw error
  }
}

/** Puts the earlier work on the newest main as uncommitted changes, so the pull request always has one commit. */
function continueEarlierWork(folder, git, branch) {
  if (succeeds('git', ['-C', folder, 'merge', '--squash', `origin/${branch}`])) return '\n\nThe folder contains your earlier work. Read the last comments, and correct the problems.'
  const conflicts = git('diff', '--name-only', '--diff-filter=U')
  if (!conflicts) throw new Error(`Cannot merge ${branch}.`)
  git('add', '--all')
  return `\n\nThe folder contains your earlier work, but it has conflicts with the newest main. First remove the conflict markers in these files:\n${conflicts}`
}

function completeDeveloper({ ticket, report, commit }) {
  let message = 'The developer changed no file.'
  if (commit) {
    const branch = branchOf(ticket)
    run('git', ['push', '--quiet', '--force', 'origin', `${commit}:refs/heads/${branch}`])
    if (pullRequestState(branch) !== 'OPEN') {
      run('gh', ['pr', 'create', '--head', branch, '--base', 'main', '--title', run('git', ['log', '-1', '--format=%s', commit]), '--body', report || 'No report.'])
    }
    message = `The pull request of the branch ${branch} is ready for review.`
  }
  lpm('fail', { ticket, report, message, action: 'escalate', escalate: { to: options.reviewer, kind: 'agent' } })
}

function completeLead({ ticket, report }) {
  if (pullRequestState(branchOf(ticket)) === 'MERGED') lpm('complete', { ticket, report })
  else lpm('fail', { ticket, report, message: 'The lead did not merge the change.', action: 'escalate', escalate: { to: options.developers, kind: 'agent' } })
}

function pullRequestState(branch) {
  const [newest] = JSON.parse(run('gh', ['pr', 'list', '--head', branch, '--state', 'all', '--limit', '1', '--json', 'state']))
  return newest?.state
}

if (operation === 'next') console.log(JSON.stringify(next()))
else {
  if (operation === 'fail') lpm('fail', input)
  else if (role === 'lead') completeLead(input)
  else completeDeveloper(input)
  console.log('{}')
}
```

## 6. Prepare the worktrees

Create `.agent_sessions/config.yml`:

```yaml
worktree:
  link: []                       # for example [node_modules]
  copy: []                       # for example [.env]
  run: ["lpm worktree link"]     # the agents in a worktree can read the board
```

Workers start from `origin/main`, so commit these files and push them:

```sh
git add .gitignore .agent_sessions
git commit -m "Add a squad of agents"
git push origin main
agent session list
```

`agent session list` prints `developer` and `lead`. If a file has an error, the message names the file and the key.

## 7. Write the first tickets

`lpm` puts a story in a feature, a feature in an epic, and an epic in a program:

```sh
lpm new program "My product"
lpm new epic "First version" --parent APP-1
lpm new feature "Greetings" --parent APP-2
lpm new user_story "Greet a person by name" --parent APP-3
lpm new user_story "Greet in Spanish" --parent APP-3 --depends-on APP-4
```

Write the body of each ticket in a file outside the project, for example `~/greet.md`:

```markdown
As a **visitor**, I want **a greeting with my name**, so that **the page feels personal**.

## Acceptance Criteria

- [ ] `greet("Ana")` returns `Hello, Ana!`.
- [ ] `greet("")` throws an error.

## Definition of Done

- [ ] Tests cover each criterion.
- [ ] `README.md` shows an example.
```

Then set the body, and give the ticket to the developers. The status `ready` puts it in their queue. Do this for each ticket:

```sh
lpm set APP-4 --body-file ~/greet.md
lpm move APP-4 --status ready --assignee RS-2
```

- The body is the most important input of the squad. State what must be true at the end, not how to write the code.
- Use `--depends-on` when a ticket needs the code of a different ticket. Tickets without a dependency run in parallel.

## 8. Start the squad

Use one terminal for each worker. Start all of them in the main folder of the project, not in a worktree:

```sh
WORKTREE=dev-1 agent run developer --worktree dev-1
```

```sh
WORKTREE=dev-2 agent run developer --worktree dev-2
```

```sh
WORKTREE=lead LPM_USER=RS-3 agent run lead --worktree lead
```

- The first start creates the worktrees in `../<project>-worktrees/`. Later starts use them again.
- To add a developer, use a new name: `WORKTREE=dev-3 agent run developer --worktree dev-3`.
- Ctrl+C stops a worker. It saves the unfinished changes in a local branch and returns the ticket to the queue.
- Do not edit files in these worktrees. Each worker owns its folder.

## 9. Follow the work and decide

```sh
LPM_USER=RS-2 lpm task next   # the queue of the developers
lpm flag list                 # the tickets that wait for you
lpm comment APP-4 --list       # the history of a ticket
gh pr list                    # the open pull requests
agent stats                   # cost, tokens and failures for each session type
git pull                      # your main folder does not follow the merges by itself
```

When the lead asks you for help, the ticket has the flag `help` and your id. Answer in a comment, then return the ticket:

```sh
lpm comment APP-4 "Use the formal form of the greeting."
lpm flag clear APP-4 --comment "Answered."
lpm move APP-4 --status ready --assignee RS-2
```

For a larger review of the plan, start the lead without a worker. It reads the board and creates tickets. Your folder must have no uncommitted changes, because the guardrail `read-only` checks it:

```sh
LPM_USER=RS-3 agent session new lead --prompt "Read the board and the documentation. Which step has the most value now? Create at most 3 tickets for the developers, each with acceptance criteria. Also create a ticket for each document that does not agree with the code."
```

## Choices

**You want to merge yourself.** Add `- { action: shell, resource: "gh pr merge*", effect: deny }` to the permissions of the lead. In its instructions, replace step 4 with "If the change is correct, call `ask_for_help` with the reason: approved, please merge". You then get each approved ticket with a flag. After the merge, run `lpm flag clear`, then `lpm move <id> --status done`.

**The lead must approve on GitHub.** GitHub does not permit an account to approve its own pull request. Give the lead a second account: start its worker with a different `GH_TOKEN`, and add `gh pr review <branch> --approve` to step 4.

**Different models.** Change `model` and `effort` in `session.yml`. To use a stronger model only for some tickets, use `route` in the worker file. See [Worker](../features/worker.md).

**A second level of support.** Add a third session type and worker, for example an architect. Change `escalate` of the lead to that agent, and `escalate` of the architect to you.

## Limits that you must know

- **The rules are not a sandbox.** An agent runs shell commands with your rights. The rules prevent mistakes, not an attack. Use a separate computer or a container for work without supervision, and protect the branch `main` on GitHub.
- **No limit for returns.** The instructions tell the lead to ask you after 3 returns, but no code enforces it. Look at `agent stats` and set a spending limit at your model provider.
- **One computer.** The guide assumes that all workers use the same board folder.
- **A stopped process.** If a worker process is killed, its ticket stays `in_progress`. Run `lpm move <id> --status ready`.
- **Old branches.** Nothing deletes the branches `ticket/...` on GitHub or the local branches `agent/...-attempt-...`.

## When something is wrong

| Symptom | Cause and solution |
| --- | --- |
| `The project folder has uncommitted changes` | The worktree is not clean. Run `git -C ../<project>-worktrees/dev-1 status`. |
| `Set WORKTREE to the name that you use with --worktree` | The two names in the start command are different. |
| `cannot lock ref` | Two workers ran `git fetch` at the same moment. The worker tries again. Do nothing. |
| A worker gets no ticket | The ticket needs the status `ready`, the correct assignee, no flag, and finished dependencies. `LPM_USER=RS-2 lpm task next` shows what the worker sees. |
| The worker stops with exit code 1 | It prints the reason. Frequent causes are the credentials of the model and a `setup` command. |
| Each ticket escalates | Run `npm test` in the worktree. If it fails there without a change, the worktree misses a file. Add it to `link` or `copy`. |
