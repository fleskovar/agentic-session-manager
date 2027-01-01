# Design: a cockpit for squads and workers

Status: approved and built on 2027-01-01. [Cockpit](../features/cockpit.md) describes the present behaviour.

The **cockpit** is a terminal screen that shows all workers of a project. A person uses it to see the progress and the cost, to correct an agent, and to stop or start a worker. It does not show the chat of an agent.

## Scope

| Decision | Reason |
| --- | --- |
| One cockpit covers one project: all its squads and its single workers | A person leads a project, and a project can have several squads |
| The workers are independent processes. The cockpit connects to them | An accidental close of the screen must not stop a squad |
| Facts only. No model writes a summary | Facts are free and immediate |
| A cockpit never starts a worker again by itself | `asm` has no hidden behaviour |

Not in the first version:

- desktop notifications
- a cost limit for a full squad
- automatic restarts
- a different model for a worker that runs
- conversations in Claude Code
- sessions of `asm session new`
- other computers

## Commands

| Command | Result |
| --- | --- |
| `asm squad up <name>` | Starts the workers in the background and opens the cockpit. Without a terminal, it prints the lines of the agents and waits, as before |
| `asm cockpit [squad]` | Opens the cockpit on the workers that run |
| `asm squad down <name>` | Stops a squad without the cockpit. Each ticket returns to the queue |

In the cockpit, `q` and Ctrl+C close only the view. The cockpit then says how many workers continue.

## Screen

The squad view:

```text
 shop · 3 of 4 working · 2h 14m · today $18.42 · all time $143.90
 NEEDS YOU
 ! SH-31  Cart rounding      parked by you    handover note ready       12m
 ! SH-27  Login retry        asked for help   "Which error text?"       41m
 WORKERS               MODEL         TICKET   DOING                TIME   COST
 > python-developer    sonnet-5-6    SH-33    edit cart.py  4s      18m  $1.20
   senior-developer    opus-5-6      SH-35    checks: tests         52m  $6.75
   supervisor          opus-5-6      -        waits for a ticket     9m  $2.10
   troubleshooter      opus-5-6      -        stopped                 -  $0.00
 COMPLETED                                    UPCOMING
 SH-30  done       24m  $2.31  2 attempts     SH-34  ready         Python Dev.
 SH-29  escalated  61m  $5.02  1 attempt      SH-36  after SH-34   Senior Dev.
 enter open · m message · f finish · p park · k kill · s start · c copy · q close
```

The worker view:

```text
 python-developer · developer+python · sonnet-5-6 · run 2h 14m · $9.87
 SH-33 Discount codes · working · 18m · $1.20 · attempt 1 · feature/SH-12
 LAST MESSAGE  The rounding test fails for 3 items. I correct total() next.
 ACTIVITY                                     CHANGED FILES
 14:02:11  edit   src/cart.py                 M src/cart.py        +14 -3
 14:01:58  shell  pytest tests/test_cart.py   A tests/test_cart.py +40
 CHECKS  tests blocked 1 time: 2 tests failed
 COMPLETED and UPCOMING of this worker
 m message · i interrupt + message · o open conversation · l log · tab next
```

- "Needs you" is there only when it has an entry: a parked, killed, escalated or crashed ticket.
- A worker shows the time and the cost of its ticket and of its run. A squad shows the cost of today and of all time.
- A completed ticket shows the sum of all its attempts, by all agents.
- A model without a price shows "no price", not `$0.00`.
- Sessions from before this change have no squad, so they are not in the totals.

The library is `@earendil-works/pi-tui`. It has 3 dependencies, a full-screen mode and classes, and it needs no build step. A trial with invented data proved the library: the two views, the text field, a new window size, and the change to a different program and back. Rejected: Ink, because it needs React and has 23 dependencies. Rejected: no library, because we would write the layout, the scrolling and the text input ourselves.

## Control of an agent

**Only `asm` starts or contacts OpenCode.** Otherwise nobody can guarantee that the skills, the guardrails and the plugins of the session type are active. All of this code is in `open-code.ts`, and a test checks it.

For a ticket, `asm` starts a private OpenCode server with the session folder. The server listens only on `127.0.0.1`, with a random password that only the user can read. `asm session new` does not change.

| Action | Result |
| --- | --- |
| Message | The agent gets it after its present command, and continues |
| Interrupt with a message | The present command stops, and the agent gets the message |
| Open the conversation | OpenCode shows the live conversation. `ticket_timeout` and the reminders wait until the person leaves |

The comment that closes the ticket lists the texts below "Messages from a person".

Rejected: `opencode run` for a ticket. After an interrupt it ends with exit code 1, although the agent continues. A person could also not open a conversation without a stop of the agent.

Tests on 2027-01-01 with OpenCode 2.6.7, a scripted model and macOS:

| Test | Result |
| --- | --- |
| A message during a command of 8 seconds | The agent got it when the command ended |
| A message with an interrupt | The agent got it after 0.1 seconds |
| A message in the live conversation | The agent got it, and its command continued after the view closed |
| A session folder of `asm` in a server | The skills, the instructions, the plugin, the `deny` rule and the guardrails were active |
| The same for a message in the live conversation | The same parts were active. The `deny` rule was not tested |
| A request without the password | Status 401 |
| `SIGKILL` of OpenCode during a command | The command ended too |

## Stop and resume

| Action | The agent | The work | The ticket |
| --- | --- | --- | --- |
| Finish | Completes its ticket | One commit, as usual | Closes |
| Park | Writes a handover note with the tool `park_ticket` | Saved in a branch | Waits for a person |
| Kill | Ends immediately, with its commands | Saved in a branch as it is | Waits for a person |

- After each action, the worker stops. Each action applies to one worker or to a full squad.
- Kill asks for one more key before it starts. If the worker process does not answer, the cockpit stops it and does the save.
- The cockpit does not kill an agent that does not park. It shows how long it waits.
- The `stop` guardrails do not run for parked work, because the work is not complete.
- On an `lpm` board, a ticket that waits has the flag `paused`. A return to the queue would let a different agent take it a few seconds later.
- **Resume** releases the ticket. The person can add a message. A new conversation starts from the saved files, the handover note and the message. Rejected: the same conversation, because it ties the ticket to one agent and pays for the old context again.

**After a crash,** the cockpit shows the worker as "crashed" and the ticket in "Needs you". When a person starts the worker, it first saves the old changes and returns the ticket to the queue.

## Start and copy

- Start runs an agent of the squad file that does not run.
- Copy adds an agent for this run only, for example `python-developer-2`. The squad file does not change. The copy gets the tickets of the role, so only an agent with a role can have a copy. It stays on the board as a member.
- When a start needs a login or a package, the cockpit gives the terminal to the questions of `asm squad up`, and then returns.
- Each run has one log file in the state folder of `asm`. `asm` keeps the last 10 runs of each agent.

## Queue

The contract of a provider gets two optional operations. The cockpit does not know `lpm`.

| Operation | Result |
| --- | --- |
| `list` | The upcoming tickets in the predicted order, and the tickets that wait for a person |
| `release` | Returns a ticket that waits for a person to the queue, with a message for the next agent |

The provider for `lpm` takes the order from `lpm queue simulate`, and all other facts from the JSON tools of `lpm`. Version 0.1.17 has no JSON output for the simulation, so the provider reads only the ids from its table. Without `list`, the cockpit says that the list is not available. Without `release`, the person releases the ticket in the queue.
