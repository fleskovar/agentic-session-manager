import { spawn, type ChildProcess } from 'node:child_process'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import type { Readable, Writable } from 'node:stream'
import type { Person } from '../domain/interviewer.ts'
import { loadProjectConfig, loadSessionType } from '../infrastructure/settings.ts'
import type { SquadFile } from '../infrastructure/tickets/squad-file.ts'
import { AgentPackage } from './agent-package.ts'
import { GuardrailPackages } from './guardrail-packages.ts'
import { ModelAccess } from './model-access.ts'
import { createWorktree, findWorktree, mainProjectFolder } from './worktree.ts'

const CLI = join(import.meta.dirname, '../entry/cli.ts')

/** Puts the agents of a squad on the board and runs their workers. */
export class SquadRunner {
  readonly #file: SquadFile

  constructor(file: SquadFile) {
    this.#file = file
  }

  /** Puts each agent and its role on the board. It changes nothing that the board has. `copy` is the name of a temporary copy of `agent`. A squad without a board has nothing to do here. */
  join(agent?: string, copy?: string): void {
    for (const [name, { role, description }] of Object.entries(this.#file.squad.agents)) this.#file.roster?.join(name, role, description)
    if (agent === undefined || copy === undefined) return
    const { role } = this.#file.member(agent, copy)
    this.#file.roster?.join(copy, role, this.#file.agent(agent).description)
  }

  /** Checks apm, connects the accounts, installs the packages, joins the board, starts one process for each agent and waits for all of them. Returns 1 when one of them failed. */
  async start(agents: string[], person: Person): Promise<number> {
    await this.#prepareApm(agents, person)
    await this.#prepareModels(agents, person)
    await this.#preparePackages(agents, person)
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

  /** Checks apm one time for all agents, before the first login. */
  async #prepareApm(agents: string[], person: Person): Promise<void> {
    const sessionTypes = agents.flatMap((name) => {
      const { session_type, route } = this.#file.agent(name)
      const sessionType = loadSessionType(this.#file.project, session_type)
      return [sessionType, ...route.map(({ set }) => ({ ...sessionType, ...set }))]
    })
    await AgentPackage.prepare(sessionTypes, person)
  }

  /** Connects the accounts of all agents now, because each agent runs in its own process without a terminal. */
  async #prepareModels(agents: string[], person: Person): Promise<void> {
    const settings = agents.map((agent) => this.#file.agent(agent))
    const accepted = new Set<string>()
    for (const { session_type, route } of settings) {
      const asked = new Set<string>()
      // Agents can use the same model, and one answer is sufficient. When one agent repeats a question, its login failed again, and the person must answer.
      const confirm = async (question: string) => {
        const isRepeated = asked.has(question)
        asked.add(question)
        if (accepted.has(question) && !isRepeated) return true
        const isAccepted = await person.confirm(question)
        if (isAccepted) accepted.add(question)
        return isAccepted
      }
      const sessionType = loadSessionType(this.#file.project, session_type)
      await ModelAccess.forWorker(sessionType, route, { isPresent: person.isPresent, confirm }).prepare()
    }
  }

  /** Installs the packages of all agents with one question. The worktrees link the environment of the project. */
  async #preparePackages(agents: string[], person: Person): Promise<void> {
    const { project } = this.#file
    const guardrails = agents.flatMap((name) => {
      const agent = this.#file.agent(name)
      return GuardrailPackages.guardrailsOf(project, loadSessionType(project, agent.session_type), agent)
    })
    await new GuardrailPackages(guardrails, loadProjectConfig(project), project, person).prepare()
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
