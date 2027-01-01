import { spawn } from 'node:child_process'
import { closeSync, openSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import type { Person } from '../domain/interviewer.ts'
import { SessionModels } from '../domain/session-models.ts'
import type { SquadMember } from '../domain/squad.ts'
import { RunFolder } from '../infrastructure/run-folder.ts'
import { loadProjectConfig, loadSessionType } from '../infrastructure/settings.ts'
import type { SquadFile } from '../infrastructure/tickets/squad-file.ts'
import { AgentPackage } from './agent-package.ts'
import { GuardrailPackages } from './guardrail-packages.ts'
import { ModelAccess } from './model-access.ts'
import { createWorktree, findWorktree, mainProjectFolder } from './worktree.ts'

const POLL_MS = 200
/** An agent needs time to save its changes and to tell the provider. */
const STOP_TIME_MS = 60_000
const CLI = join(import.meta.dirname, '../entry/cli.ts')

/** Puts the agents of a squad on the board and runs their workers. */
export class SquadRunner {
  readonly #file: SquadFile
  readonly #mainProject: string

  constructor(file: SquadFile) {
    this.#file = file
    this.#mainProject = mainProjectFolder(file.project)
  }

  /** Puts each agent and its role on the board. It changes nothing that the board has. `copy` is the name of a temporary copy of `agent`. A squad without a board has nothing to do here. */
  join(agent?: string, copy?: string): void {
    for (const [name, { role, description }] of Object.entries(this.#file.squad.agents)) this.#file.roster?.join(name, role, description)
    if (agent === undefined || copy === undefined) return
    const { role } = this.#file.member(agent, copy)
    this.#file.roster?.join(copy, role, this.#file.agent(agent).description)
  }

  /** Checks apm, connects the accounts, installs the packages, joins the board and starts one process in the background for each agent that does not run. */
  async start(agents: string[], person: Person): Promise<RunFolder[]> {
    const active = new Set(this.active().map((run) => run.read().agent))
    const members = agents.map((agent) => this.#file.member(agent))
    for (const { agent } of members) if (active.has(agent)) console.error(`${agent} runs already.`)
    return this.#startAll(members.filter(({ agent }) => !active.has(agent)), person)
  }

  /** Starts a temporary copy of the agent. The squad file does not change. */
  async copy(agent: string, person: Person): Promise<RunFolder[]> {
    const used = new Set([...Object.keys(this.#file.squad.agents), ...this.active().map((run) => run.read().agent)])
    let number = 2
    while (used.has(`${agent}-${number}`)) number += 1
    return this.#startAll([this.#file.member(agent, `${agent}-${number}`)], person)
  }

  /** The runs of this squad whose process is alive. */
  active(): RunFolder[] {
    return RunFolder.all(this.#mainProject).filter((run) => run.read().squad === this.#file.squad.name && run.isAlive())
  }

  /** Prints the lines of the agents until all of them end. SIGINT and SIGTERM stop the agents. Returns 1 when one of them failed. */
  async wait(runs: RunFolder[]): Promise<number> {
    const stop = () => void this.stop(runs)
    process.on('SIGINT', stop).on('SIGTERM', stop)
    const width = Math.max(0, ...runs.map((run) => run.read().agent.length))
    try {
      const codes = await Promise.all(runs.map((run) => this.#follow(run, run.read().agent.padEnd(width))))
      return codes.every((code) => code === 0) ? 0 : 1
    } finally {
      process.off('SIGINT', stop).off('SIGTERM', stop)
    }
  }

  /** Each agent saves its changes, returns its ticket to the queue and ends. Returns the runs that did not end in time. */
  async stop(runs = this.active()): Promise<RunFolder[]> {
    const signalled = new Set<string>()
    for (const end = Date.now() + STOP_TIME_MS; Date.now() < end && runs.some((run) => run.isAlive()); await sleep(POLL_MS)) {
      for (const run of runs) {
        const { pid } = run.read()
        // A process that starts writes its id after some time.
        if (pid === undefined || signalled.has(run.id) || !run.isAlive()) continue
        signalled.add(run.id)
        try {
          process.kill(pid, 'SIGINT')
        } catch {
          // The process ended at this moment.
        }
      }
    }
    return runs.filter((run) => run.isAlive())
  }

  async #startAll(members: SquadMember[], person: Person): Promise<RunFolder[]> {
    const agents = members.map(({ agent, copy_of }) => copy_of ?? agent)
    if (agents.length === 0) return []
    await this.#prepareApm(agents, person)
    await this.#prepareModels(agents, person)
    await this.#preparePackages(agents, person)
    this.join()
    // The worktrees come first and one after the other, because git locks its files.
    const worktrees = members.map(({ agent }) => this.#worktree(agent))
    return members.map((member, index) => this.#startAgent(member, worktrees[index] ?? ''))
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

  /** The project folder in the worktree of the agent. */
  #worktree(name: string): string {
    const options = { project: this.#mainProject, name, settings: loadProjectConfig(this.#file.project).worktree }
    return findWorktree(options) ?? createWorktree({ ...options, link: true })
  }

  /** The process does not end with this one. */
  #startAgent(member: SquadMember, folder: string): RunFolder {
    const { squad, agent, copy_of } = member
    const { project } = this.#file
    const sessionType = loadSessionType(project, this.#file.agent(copy_of ?? agent).session_type)
    const run = RunFolder.create(this.#mainProject, { ...member, session_type: sessionType.reference.toString(), model: new SessionModels(sessionType).reference(), folder })
    const log = openSync(run.logFile, 'a')
    const args = ['run', `${squad}/${copy_of ?? agent}`, '--worktree', agent, ...(copy_of === undefined ? [] : ['--as', agent])]
    spawn(process.execPath, [CLI, ...args], { cwd: project, env: { ...process.env, ASM_RUN: run.id }, detached: true, stdio: ['ignore', log, log] }).unref()
    closeSync(log)
    return run
  }

  /** Prints the log of a run until it ends, and returns its exit code. */
  async #follow(run: RunFolder, label: string): Promise<number> {
    const print = (line: string) => process.stderr.write(`${label} | ${line}\n`)
    let printed = 0
    let isAlive = true
    while (isAlive) {
      isAlive = run.isAlive()
      const lines = readFileSync(run.logFile, 'utf8').split('\n').slice(0, -1)
      lines.slice(printed).forEach(print)
      printed = lines.length
      if (isAlive) await sleep(POLL_MS)
    }
    const { exit_code = 1 } = run.read()
    print(exit_code === 0 ? 'The agent stopped.' : `The agent stopped with exit code ${exit_code}.`)
    return exit_code
  }
}
