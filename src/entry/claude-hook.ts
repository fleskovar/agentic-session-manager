import { readFileSync } from 'node:fs'
import { ConversationGuard } from '../application/conversation-guard.ts'
import { HookCall } from '../infrastructure/claude/hook-call.ts'

// Claude Code starts this file for each hook of a workspace session: node claude-hook.ts <checkout>

const [checkout = ''] = process.argv.slice(2)
// Claude Code reads the answer from the standard output. A guardrail can print text too, so its text goes to the error output.
const print = process.stdout.write.bind(process.stdout)
process.stdout.write = process.stderr.write.bind(process.stderr)
// Claude Code sends a signal at the time limit of the hook and when the person presses Esc. The exit stops the commands of the guardrails.
for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(signal, () => process.exit(1))

const call = HookCall.read(readFileSync(0, 'utf8'))
const { effect, message } = await new ConversationGuard({ checkout, startFolder: process.env.CLAUDE_PROJECT_DIR ?? checkout }, call).answer()
// A guardrail that is too slow can still run.
print(call.output(effect, message), () => process.exit())
