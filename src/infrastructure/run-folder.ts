import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { AgentConnection } from '../domain/agent-connection.ts'
import type { WorkerCommand } from '../domain/worker-command.ts'
import type { WorkerRun } from '../domain/worker-run.ts'
import { JsonFile } from './json-file.ts'
import { ProcessLock } from './process-lock.ts'
import { projectStateFolder } from './state.ts'

/** For each agent. */
const MAX_RUNS = 10
/** A process that starts needs this time at most to take its lock. */
const START_TIME_MS = 15_000

/** The facts that the starter of a worker knows. */
export type NewRun = Pick<WorkerRun, 'agent' | 'squad' | 'role' | 'copy_of' | 'session_type' | 'model' | 'folder'>

/** The folder of one run in the state folder: its state, its commands, its connection and its log. The worker and the cockpit share only this folder. */
export class RunFolder {
  readonly id: string
  readonly logFile: string
  readonly #folder: string
  /** The worker has it. The system releases it when the process ends. */
  readonly #life: ProcessLock
  /** The cockpit has it while a person is in the conversation. */
  readonly #view: ProcessLock
  /** The number of commands that the worker took. */
  #taken = 0

  private constructor(runs: string, id: string) {
    this.id = id
    this.#folder = join(runs, id)
    this.logFile = join(this.#folder, 'log.txt')
    this.#life = new ProcessLock(join(this.#folder, 'life.lock'))
    this.#view = new ProcessLock(join(this.#folder, 'view.lock'))
  }

  /** `project` is the project folder in the main checkout. Deletes the oldest runs of the agent. */
  static create(project: string, run: NewRun): RunFolder {
    const earlier = RunFolder.all(project).filter((folder) => folder.read().agent === run.agent)
    // The work of a crashed run is not saved yet, so its folder must stay.
    const ended = earlier.slice(MAX_RUNS - 1).filter((folder) => folder.read().exit_code !== undefined && !folder.isAlive())
    for (const folder of ended) rmSync(folder.#folder, { recursive: true, force: true })
    const now = new Date().toISOString()
    const folder = new RunFolder(RunFolder.#runs(project), `${now.replace(/[:.]/g, '-')}-${run.agent.replace(/[^\w-]+/g, '-')}`)
    mkdirSync(folder.#folder, { mode: 0o700 })
    folder.write({ ...run, id: folder.id, started: now, phase: 'starting', phase_since: now, cost: 0, has_price: true })
    return folder
  }

  static open(project: string, id: string): RunFolder {
    return new RunFolder(RunFolder.#runs(project), id)
  }

  /** The newest run is the first. */
  static all(project: string): RunFolder[] {
    const runs = RunFolder.#runs(project)
    return readdirSync(runs).sort().reverse().map((id) => new RunFolder(runs, id)).filter((folder) => existsSync(folder.#file('run.json')))
  }

  static #runs(project: string): string {
    const folder = join(projectStateFolder(project), 'runs')
    mkdirSync(folder, { recursive: true })
    return folder
  }

  read(): WorkerRun {
    return JSON.parse(readFileSync(this.#file('run.json'), 'utf8')) as WorkerRun
  }

  write(run: WorkerRun): void {
    JsonFile.save(this.#file('run.json'), run)
  }

  /** Shows to the other processes that the run is alive, until the action ends. */
  live<Result>(action: () => Promise<Result>): Promise<Result> {
    return this.#life.run(action)
  }

  /** False without an exit code is a crash. */
  isAlive(): boolean {
    if (this.#life.isTaken()) return true
    const { phase, started, exit_code } = this.read()
    return phase === 'starting' && exit_code === undefined && Date.now() - Date.parse(started) < START_TIME_MS
  }

  /** The worker reads the command in less than one second. */
  send(command: WorkerCommand): void {
    appendFileSync(this.#file('commands.jsonl'), `${JSON.stringify(command)}\n`)
  }

  /** The commands since the last call. */
  takeCommands(): WorkerCommand[] {
    if (!existsSync(this.#file('commands.jsonl'))) return []
    const lines = readFileSync(this.#file('commands.jsonl'), 'utf8').split('\n').slice(0, -1)
    const commands = lines.slice(this.#taken).map((line) => JSON.parse(line) as WorkerCommand)
    this.#taken = lines.length
    return commands
  }

  /** Nothing while no agent works. */
  connection(): AgentConnection | undefined {
    const file = this.#file('connection.json')
    return existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as AgentConnection) : undefined
  }

  /** Only the user of this computer can read the password. */
  share(connection: AgentConnection): void {
    writeFileSync(this.#file('connection.json'), JSON.stringify(connection), { mode: 0o600 })
  }

  unshare(): void {
    rmSync(this.#file('connection.json'), { force: true })
  }

  /** Tells the worker that a person is in the conversation, until the action ends. */
  watch<Result>(action: () => Promise<Result>): Promise<Result> {
    return this.#view.run(action)
  }

  isWatched(): boolean {
    return this.#view.isTaken()
  }

  #file(name: string): string {
    return join(this.#folder, name)
  }
}
