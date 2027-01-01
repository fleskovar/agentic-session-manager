# Cockpit

A person sees all workers of a project on one terminal screen: what each agent does now, its tickets, its time and its cost. From the same screen, the person corrects, stops, starts or copies a worker. The screen does not show the chat of an agent.

## Behavior

- `asm squad up <name>` starts the agents in the background and opens the cockpit. `asm cockpit [squad]` opens it on the workers that run. It also shows a worker that started with `asm run`.
- Each worker is an independent process. `q` and Ctrl+C close only the cockpit, and it then prints how many workers continue.
- `asm squad down <name>` stops a squad without the cockpit. Each agent saves its changes and returns its ticket.
- Without a terminal, or with `--yes`, `asm squad up` opens no cockpit. It prints the lines of the agents and waits. Ctrl+C then stops the agents.
- The screen shows only facts. No model writes a summary.

### What the screen shows

| Part | Content |
| --- | --- |
| First line | The agents that have a ticket, the time since the first start, the cost of today and the cost of all time |
| NEEDS YOU | The parked, killed, escalated and crashed tickets. The part is absent when no ticket waits. The selected ticket shows its last message |
| WORKERS | The model, the ticket and the present action of each agent. With a ticket, the time and the cost are those of the ticket. Without one, they are those of the present state and of the run |
| COMPLETED | The result of each ticket, with the time and the cost of all attempts by all agents. `×2` means two attempts |
| UPCOMING | The next tickets in the predicted order, and what each one waits for |

- Enter opens the worker view: the last message of the agent, its last tool calls, its changed files and the checks that blocked it.
- "no price" means that OpenCode knows no price for the model. `+` after an amount means that a part of the work has no price.
- The totals contain no session from before this function.
- The list of the upcoming tickets comes from the provider. Without the operation `list`, the cockpit gives the reason in place of the list.

### Keys

| Key | Action |
| --- | --- |
| Up, Down, Enter, Esc | Select a line, open a worker, go back |
| Tab | The next squad. In the worker view, the next worker |
| `m` | Send a message. The agent reads it after its present command |
| `i` | Stop the present command and send a message |
| `o` | Open the live conversation in OpenCode. Ctrl+C goes back to the cockpit |
| `f` | Finish: the worker completes its ticket and stops |
| `p` | Park: the agent writes a handover note, and the worker saves the work and stops |
| `k` | Kill: the agent and its command stop immediately. Needs the key `y` |
| `F`, `P`, `K` | The same for each worker of the squad |
| `r` | Resume the selected ticket in "NEEDS YOU", with an optional message |
| `s`, `c` | Start an agent that does not run. Start a temporary copy of an agent that has a role |
| `l` | Show the log of the worker with `less` |
| `q`, Ctrl+C | Close the cockpit |

- The last line shows only the keys that have an effect now.
- While a person is in the live conversation, `ticket_timeout` and the reminders wait. The agent continues alone after the person leaves.
- The comment that closes the ticket lists the messages below "Messages from a person".
- A parked or killed ticket waits for the person, and no agent takes it. The saved work is in the branch `agent/<ticket>-attempt-<n>`. The `stop` guardrails do not run for it.
- **Resume** returns the ticket to the role of the agent, or to the agent if it has no role. A new conversation starts from the saved files, the handover note and the message. When the files have conflicts with newer commits, the agent gets their names.
- A worker that does not answer a kill for 5 seconds loses its process. The cockpit then saves the work. A second kill does this immediately.
- A worker whose process ended without a result is "crashed". Nothing starts it again. The key `r` on its ticket, or the next start of the agent, saves the work and returns the ticket.
- A copy has the name `<agent>-2`. The squad file does not change, and the copy stays on the board as a member.
- When a start needs a login or a package, the questions appear in the terminal. Then the cockpit comes back.

## Code

- `src/entry/cockpit-screen.ts`, `CockpitScreen`: the keys and the screen. `SquadView`, `WorkerView` and `ScreenText` beside it make the lines.
- `src/application/cockpit.ts`, `Cockpit`: what the screen shows and does. It draws nothing.
- `src/application/worker-control.ts`, `WorkerControl`: writes the state of a worker and does the commands of a person.
- `src/application/run-recovery.ts`, `RunRecovery`: saves the work of a dead process.
- `src/infrastructure/run-folder.ts`, `RunFolder`, and `src/infrastructure/ticket-history.ts`, `TicketHistory`: the files that the worker and the cockpit share.
- Tests: `test/cockpit.test.ts`, `test/cockpit-views.test.ts`, `test/cockpit-terminal.test.ts`, `test/squad-control.test.ts`, `test/worker-control.test.ts`

## Rules

- The cockpit does not know `lpm`. It uses only the operations of a provider, so it also works with a different queue.
- Only `asm` starts or contacts OpenCode. Otherwise nobody can guarantee the skills, the guardrails and the plugins of the session type.
- Delete control characters from each text of an agent or a board before the screen shows it. Such a text could otherwise control the terminal.
- The cockpit never starts a worker again by itself.
- Only `src/entry/` uses the library `@earendil-works/pi-tui`.

## Related

- [Squads](squads.md): the file with the agents.
- [Worker](worker.md): what each agent does with a ticket.
- [Design](../design/cockpit.md): the decisions and the rejected options.
