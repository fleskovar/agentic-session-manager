import { spawn, type ChildProcess } from 'node:child_process'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import type { Readable, Writable } from 'node:stream'
import { loadProjectConfig } from '../infrastructure/settings.ts'
import type { Roster } from '../infrastructure/tickets/roster.ts'
import type { SquadFile } from '../infrastructure/tickets/squad-file.ts'
import { createWorktree, findWorktree, mainProjectFolder } from './worktree.ts'

const CLI = join(import.meta.dirname, '../entry/cli.ts')

/** Puts the agents of a squad on the board and runs their workers. */
export class SquadRunner {
  readonly #file: SquadFile
  readonly #roster: Roster

  constructor(file: SquadFile, roster: Roster) {
    this.#file = file
    this.#roster = roster
  }

  /** Puts each agent and its role on the board. It changes nothing that the board has. */
  join(): void {
    for (const [name, { role, description }] of Object.entries(this.#file.squad.agents)) this.#roster.join(name, role, description)
  }

  /** Joins the board, starts one process for each agent and waits for all of them. Returns 1 when one of them failed. */
  async start(agents: string[]): Promise<number> {
    for (const agent of agents) this.#file.agent(agent)
    this.join()
    // The worktrees come first and one after the other, because git locks its files.
    for (const agent of agents) this.#createWorktree(agent)
    const width = Math.max(...agents.map((agent) => agent.length))
    const children = agents.map((agent) => this.#startAgent(agent))
    // In a terminal, Ctrl+C also reaches the workers directly. A second signal does not change what they do.
    const stop = () => children.forEach((child) => child.kill('SIGINT'))
    process.on('SIGINT', stop).on('SIGTERM', stop)
    try {
      const codes = await Promise.all(children.map((child, index) => this.#follow(child, (agents[index] ?? '').padEnd(width))))
      return codes.every((code) => code === 0) ? 0 : 1
    } finally {
      process.off('SIGINT', stop).off('SIGTERM', stop)
    }
  }

  #createWorktree(name: string): void {
    const { project } = this.#file
    const options = { project: mainProjectFolder(project), name, settings: loadProjectConfig(project).worktree }
    if (!findWorktree(options)) createWorktree({ ...options, link: true })
  }

  #startAgent(agent: string): ChildProcess {
    return spawn(process.execPath, [CLI, 'run', `${this.#file.squad.name}/${agent}`, '--worktree', agent], { cwd: this.#file.project, stdio: ['ignore', 'pipe', 'pipe'] })
  }

  /** Prints the output of an agent until it ends, and returns its exit code. */
  async #follow(child: ChildProcess, label: string): Promise<number> {
    const print = (line: string, output: Writable) => output.write(`${label} | ${line}\n`)
    const copy = (input: Readable | null, output: Writable) => input && createInterface(input).on('line', (line) => print(line, output))
    copy(child.stdout, process.stdout)
    copy(child.stderr, process.stderr)
    const code = await new Promise<number>((resolve, reject) => {
      child.once('error', reject)
      child.once('close', (exitCode) => resolve(exitCode ?? 1))
    })
    print(code === 0 ? 'The agent stopped.' : `The agent stopped with exit code ${code}.`, process.stderr)
    return code
  }
}
