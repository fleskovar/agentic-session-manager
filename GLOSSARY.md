# agentic-session-manager

`asm` gives a coding agent the skills, tools, instructions and guardrails that a type of work needs.

## Language

**Session type**:
A named description of the skills, tools, instructions, permissions and guardrails for one type of work.
_Avoid_: Profile, role, preset

**Session**:
One run of a **Session type** that ends when the agent stops.
_Avoid_: Run, workspace session

**Workspace session**:
A **Session type** that stays active in one checkout of a project until a person ends it or changes it. A checkout has a maximum of one, and it applies to many **Conversations**.
_Avoid_: Claude session, installed session, session

**Conversation**:
One exchange of messages between a person and an agent. Claude Code calls it a session.
_Avoid_: Chat, session, thread

**Board template**:
The file with the statuses, the types of issues and the named commands that a new board starts with.
_Avoid_: Template, kanban template

**Condition**:
A statement about files, a command or a number that must be true before a ticket closes.
_Avoid_: Acceptance criterion, command, check

**Action**:
A prompt or a command that a ticket fires one time, after a change on the board.
_Avoid_: Hook, trigger, automation

**Board role**:
A group on the board that receives tickets. An agent with the role does them in a **Session** of its **Session type**.
_Avoid_: Role, pool

**Approval path**:
A file pattern of a project. A person must approve each change of a file that matches it.
_Avoid_: Critical path, protected file

**Review ticket**:
A ticket in which a person or an agent approves the result of a different ticket. The next tickets wait for it.
_Avoid_: Approval, consultation

**Cockpit**:
The terminal screen on which a person sees and controls all workers of a project.
_Avoid_: Dashboard, TUI, monitor

**Worker run**:
The life of one worker process, from its start to its end. It can have many **Sessions**.
_Avoid_: Run, session
