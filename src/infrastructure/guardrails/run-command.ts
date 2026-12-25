import { spawn } from 'node:child_process'
import type { CommandOptions, CommandResult } from '../../domain/guardrail.ts'

const DEFAULT_TIMEOUT_SECONDS = 300
/** The end of the output has the summary of most test tools and linters. */
const MAX_OUTPUT_LENGTH = 6000

export function runCommand(command: string, cwd: string, { timeoutSeconds = DEFAULT_TIMEOUT_SECONDS, input = '', env = {} }: CommandOptions = {}): Promise<CommandResult> {
  return new Promise((resolve, reject) => {
    // A new process group lets the timeout stop the shell and all processes that it started.
    const child = spawn(command, { cwd, shell: true, detached: true, env: { ...process.env, ...env } })
    let output = ''
    let timedOut = false
    const collect = (data: Buffer) => { output = (output + data.toString()).slice(-MAX_OUTPUT_LENGTH) }
    child.stdout.on('data', collect)
    child.stderr.on('data', collect)
    // A command that does not read its input closes the pipe. That is not an error.
    child.stdin.on('error', () => {})
    child.stdin.end(input)

    const timer = setTimeout(() => {
      timedOut = true
      if (child.pid) process.kill(-child.pid, 'SIGKILL')
    }, timeoutSeconds * 1000)
    child.once('error', (error) => { clearTimeout(timer); reject(error) })
    child.once('close', (code) => { clearTimeout(timer); resolve({ code: code ?? 1, output: output.trim(), timedOut }) })
  })
}
