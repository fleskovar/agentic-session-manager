import { spawn } from 'node:child_process'
import type { CommandOptions, CommandResult } from '../../domain/guardrail.ts'

const DEFAULT_TIMEOUT_SECONDS = 300
/** The end of the output has the summary of most test tools and linters. */
const MAX_OUTPUT_LENGTH = 6000

/** The process groups that run now. */
const groups = new Set<number>()
process.on('exit', () => groups.forEach(stopGroup))

/** `signal` stops the command. */
export function runCommand(command: string, cwd: string, { timeoutSeconds = DEFAULT_TIMEOUT_SECONDS, input = '', env = {} }: CommandOptions = {}, signal?: AbortSignal): Promise<CommandResult> {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted()
    // A new process group lets the timeout stop the shell and all processes that it started.
    const child = spawn(command, { cwd, shell: true, detached: true, env: { ...process.env, ...env } })
    const { pid } = child
    if (pid) groups.add(pid)
    let output = ''
    let timedOut = false
    const collect = (data: Buffer) => { output = (output + data.toString()).slice(-MAX_OUTPUT_LENGTH) }
    child.stdout.on('data', collect)
    child.stderr.on('data', collect)
    // A command that does not read its input closes the pipe. That is not an error.
    child.stdin.on('error', () => {})
    child.stdin.end(input)

    const stop = () => {
      timedOut = true
      if (pid) stopGroup(pid)
    }
    const timer = setTimeout(stop, timeoutSeconds * 1000)
    signal?.addEventListener('abort', stop)
    const finish = () => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', stop)
      if (pid) groups.delete(pid)
    }
    child.once('error', (error) => { finish(); reject(error) })
    child.once('close', (code) => { finish(); resolve({ code: code ?? 1, output: output.trim(), timedOut }) })
  })
}

function stopGroup(pid: number): void {
  try {
    process.kill(-pid, 'SIGKILL')
  } catch {
    // The group ended already.
  }
}
