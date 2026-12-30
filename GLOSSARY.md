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
