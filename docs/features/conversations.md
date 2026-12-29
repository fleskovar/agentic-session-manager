# Conversation index

A person or an agent finds an earlier conversation of the project by its title, its synopsis, its issues or its documents. The index gives the id, and OpenCode opens the conversation with this id.

## Behavior

- At the end of each session, `asm` writes the conversation to `.asm/conversations/index.yml`. The last conversation is first in the file.
- An entry has these keys:
  - `id`: the id of the conversation in OpenCode
  - `title`: the title from OpenCode. Without one, it is the first line of the first request
  - `synopsis`: one or two sentences from a model
  - `issues`: the ids of the issues on the `light-plan` board. Without an issue, the entry does not have this key
  - `session_type`: the name with its flavors
  - `started`: the start of the first session with this conversation
- `.asm/conversations/<id>.yml` lists the documents of the conversation: `read` and `changed`. The paths start from the project folder. A document outside the project has its full path.
- The lists contain the documents that the tools `read`, `edit`, `write` and `patch` opened, also those of the sub-agents. A document that a shell command opened is not in the lists.
- For a worker, the first issue is the ticket. The comment that the worker writes on the ticket ends with `Conversation: <id>`, also when the ticket failed.
- In each session, `issues` also gets the ids that the agent names in a call of the MCP server `light-plan` or in an `lpm` command. It also gets the issues that the agent creates, and the issue that `lpm task start` selects.
- Only the ids of issues on the board stay. A list of all issues, for example from `list_documents`, adds nothing.
- A session with no worker writes no comment on the board. To find its conversation, search for the id of the issue in `index.yml`.
- `synopsis_model` in `.asm/config.yml` selects the model for the synopsis, for example a cheap one. It can be a [model alias](model-aliases.md). Without the key, the model of the session writes the synopsis.
- The model gets the first request, the last request, the last answer and the earlier synopsis. It gets a maximum of 2,000 characters of each text.
- With a `synopsis_model` of a different provider, this provider gets these texts. The policy of the session permits the provider.
- The model writes a synopsis each time that the main agent finishes. A request that takes more than 30 seconds stops, and the entry then keeps its earlier synopsis or has none.
- A conversation that a person continues keeps one entry. The new session updates the title and the synopsis, and adds its issues and its documents.
- A session that a person stops before the first answer has an entry with no synopsis.
- A session in a worktree writes to the index of the main checkout.
- Git ignores the folder, because the text of a conversation is only on this computer.
- If the tool cannot read the board, for example because `lpm` is missing, it prints a warning. The entry then has only the ticket of the worker.
- If the tool cannot write the index, it prints a warning. The result of the session does not change.
- To read the full text of a conversation, use `opencode session export --standalone <id>`.

## Code

- `src/entry/plugin.ts`, `createPlugin`: collects the titles, the synopses and the documents in the OpenCode process.
- `src/infrastructure/opencode/conversation-log.ts`, `ConversationLog`: the file `conversations.json` in the session folder.
- `src/infrastructure/opencode/synopsis-writer.ts`, `SynopsisWriter`: the request to the model.
- `src/infrastructure/conversation-index.ts`, `ConversationIndex`: merges the conversations into the files of the project.
- `src/infrastructure/tickets/board-issues.ts`, `BoardIssues`: selects the texts that are ids of issues on the board.
- `src/infrastructure/tickets/lpm.ts`: writes the ids of the conversations in the comment on a ticket.
- `src/infrastructure/file-lock.ts`, `FileLock`: one writer at a time.
- `src/application/session.ts`, `runSession`: calls `ConversationIndex.save` after OpenCode ends.
- Tests: `test/conversation-index.test.ts`, `test/conversations.test.ts`, `test/board.test.ts`, `test/lpm-provider.test.ts`, `test/worker.test.ts`

## Rules

- `protected-files` must ignore `.asm/conversations/`. A worker protects `.asm/`, and it would delete the entries that other sessions write at the same time.
- Write the index under the lock. The agents of a squad can end at the same time.
- An error of the synopsis, of the board or of the index must not change the result of a session.
- Read the result of a call only when the call creates or selects an issue. The result of other calls can name each issue of the board.
- The name of the MCP server must be `light-plan`. The tool finds the calls by this name.
- The policy for the providers and the check of the accounts must include `synopsis_model`.

## Related

- [Skills for agents](agent-skills.md): the skill that searches the index and reads a conversation.
- [Worker](worker.md): the tickets that get the id of their conversation.
- [Agent sessions](agent-sessions.md): the sessions that write the index.
- [Session statistics](statistics.md): the cost of a synopsis is not a part of the statistics.
- [Worktrees](worktrees.md): the worktrees use the index of the main checkout.
