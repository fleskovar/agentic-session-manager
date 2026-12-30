import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { ALLOW, block, inRunningOrder, isBlocked, priorityOf, StartEvent, StopEvent, ToolEvent, type EngineOutcome, type EngineSettings, type Guardrail, type GuardrailAnswer, type GuardrailEvent, type GuardrailFailure, type GuardrailResult, type GuardrailSettings, type RunCommand } from '../domain/guardrail.ts'
import { UserError } from '../domain/user-error.ts'
import { BUILT_IN } from '../infrastructure/guardrails/registry.ts'
import { runCommand } from '../infrastructure/guardrails/run-command.ts'
import { JsonFile } from '../infrastructure/json-file.ts'

interface LoadedGuardrail extends GuardrailSettings {
  check: Guardrail
  state: Record<string, unknown>
  folder: string
}

/** How often each guardrail blocked in sequence. The engine keeps it in its folder, because each hook of Claude Code is a new process. */
interface BlockProgress {
  consecutiveBlocks: Record<string, number>
  /** The failures of each session whose agent writes its last report now. */
  reportedFailures: Record<string, GuardrailFailure[]>
}

/** Runs guardrails. It contains no knowledge of OpenCode, so a different harness can use it. */
export class GuardrailEngine {
  readonly #folder: string
  readonly #settings: EngineSettings
  readonly #guardrails: LoadedGuardrail[]
  readonly #progress: BlockProgress
  readonly #outcome: EngineOutcome = { checked: false, failures: [], counts: {} }

  /** Stops with a message when the file of a guardrail does not load. Call it before a session starts. */
  static async requireFiles(guardrails: readonly GuardrailSettings[]): Promise<void> {
    for (const guardrail of guardrails.filter(({ use }) => !BUILT_IN[use])) {
      try {
        await importGuardrail(guardrail)
      } catch (error) {
        throw new UserError(`The guardrail "${guardrail.name}" cannot start: ${error instanceof Error ? error.message : error}`, { cause: error })
      }
    }
  }

  /** Writes the settings to the session folder and runs the "start" event. */
  static async start(folder: string, settings: EngineSettings): Promise<void> {
    mkdirSync(folder, { recursive: true })
    JsonFile.save(join(folder, 'settings.json'), settings)
    const engine = GuardrailEngine.resume(folder)
    engine.#saveOutcome({})
    const failures = await engine.#run(new StartEvent())
    if (failures.length > 0) throw new Error(describe(failures))
  }

  /** For a program that keeps the engine during a session. It stops when the file of a guardrail does not load. */
  static async load(folder: string): Promise<GuardrailEngine> {
    const engine = GuardrailEngine.resume(folder)
    await GuardrailEngine.requireFiles(engine.#settings.guardrails)
    return engine
  }

  /** For a new process during a session. A guardrail whose file does not load blocks at its check, and the others run. */
  static resume(folder: string): GuardrailEngine {
    const settings = JSON.parse(readFileSync(join(folder, 'settings.json'), 'utf8')) as EngineSettings
    return new GuardrailEngine(folder, settings, inRunningOrder(settings.guardrails.map((guardrail) => loadGuardrail(folder, guardrail))))
  }

  private constructor(folder: string, settings: EngineSettings, guardrails: LoadedGuardrail[]) {
    this.#folder = folder
    this.#settings = settings
    this.#guardrails = guardrails
    const file = progressFile(folder)
    this.#progress = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) as BlockProgress : { consecutiveBlocks: {}, reportedFailures: {} }
  }

  /** True while the agent writes its last report, after too many blocks. */
  isReporting(session: string): boolean {
    return this.failures(session).length > 0
  }

  /** The failures that the agent reports now, after too many blocks. */
  failures(session: string): readonly GuardrailFailure[] {
    return this.#progress.reportedFailures[session] ?? []
  }

  /** Forgets the earlier blocks, for example after a new message of the person. */
  restart(session: string): void {
    for (const { name } of this.#guardrails) delete this.#progress.consecutiveBlocks[`${session} ${name}`]
    delete this.#progress.reportedFailures[session]
    this.#saveProgress()
  }

  /** A block tells the agent to continue, with the reason as its next message. */
  async stop(session: string): Promise<GuardrailResult> {
    if (this.isReporting(session)) {
      this.restart(session)
      return ALLOW
    }

    const failures = await this.#run(new StopEvent())
    const failed = new Set(failures.map(({ name }) => name))
    const { consecutiveBlocks, reportedFailures } = this.#progress
    for (const guardrail of this.#guardrails) {
      // Its last result stays valid, because it did not run.
      if (this.#mustWait(guardrail, failures)) continue
      const { name } = guardrail
      const key = `${session} ${name}`
      consecutiveBlocks[key] = failed.has(name) ? (consecutiveBlocks[key] ?? 0) + 1 : 0
    }
    this.#saveProgress()
    this.#saveOutcome({ checked: true, failures })
    if (failures.length === 0) return ALLOW

    const exhausted = this.#guardrails.filter(({ name, maxBlocks }) => (consecutiveBlocks[`${session} ${name}`] ?? 0) > maxBlocks)
    if (exhausted.length === 0) return block(describe(failures))

    reportedFailures[session] = failures
    this.#saveProgress()
    return block(`${describe(failures)}\n\nYou reached the maximum number of attempts for: ${exhausted.map(({ name }) => name).join(', ')}. Do not change more files. Write a short report: what fails, what you tried, and what a person must decide or correct.`)
  }

  /** Records that the agent became idle and that the guardrails did not check the result. */
  skipStop(): void {
    this.#saveOutcome({ checked: false })
  }

  async beforeTool(tool: string, input: unknown): Promise<GuardrailResult> {
    return toResult(await this.#run(new ToolEvent('before-tool', tool, input)))
  }

  async afterTool(tool: string, input: unknown): Promise<GuardrailResult> {
    return toResult(await this.#run(new ToolEvent('after-tool', tool, input)))
  }

  async #run(event: GuardrailEvent): Promise<GuardrailFailure[]> {
    const failures: GuardrailFailure[] = []
    const applicable = this.#guardrails.filter((guardrail) => event.starts(guardrail))
    // One at a time: a guardrail can change files that the next one reads.
    for (const guardrail of applicable) {
      if (this.#mustWait(guardrail, failures)) continue
      const result = await this.#check(guardrail, event)
      if (isBlocked(result)) failures.push({ name: guardrail.name, reason: result.reason })
      const counts = (this.#outcome.counts[guardrail.name] ??= { allow: 0, block: 0 })
      counts[result.verdict] += 1
    }
    if (applicable.length > 0) this.#saveOutcome({})
    return failures
  }

  /** True after the failure of a guardrail with a lower priority. */
  #mustWait(guardrail: LoadedGuardrail, failures: readonly GuardrailFailure[]): boolean {
    const failed = new Set(failures.map(({ name }) => name))
    return this.#guardrails.some((other) => failed.has(other.name) && priorityOf(other) < priorityOf(guardrail))
  }

  async #check(guardrail: LoadedGuardrail, event: GuardrailEvent): Promise<GuardrailResult> {
    const { check, state, folder, options } = guardrail
    const { project, tools } = this.#settings
    const commands = new AbortController()
    const run: RunCommand = (text, commandOptions) => runCommand(text, project, commandOptions, commands.signal)
    try {
      const result = await this.#inTime(check(event, { project, options, state, folder, tools, run }), commands)
      if (result?.verdict === 'allow') return ALLOW
      return block((result && isBlocked(result) && result.reason) || 'The guardrail did not return "allow" or a reason to block.')
    } catch (error) {
      return block(`The guardrail has an error: ${error instanceof Error ? error.message : String(error)}`)
    } finally {
      JsonFile.save(stateFile(folder), state)
    }
  }

  /** At the time limit, the guardrail blocks and its commands stop. */
  async #inTime(answer: GuardrailAnswer, commands: AbortController): Promise<GuardrailResult> {
    const { timeLimit } = this.#settings
    if (timeLimit === undefined) return answer
    let timer: NodeJS.Timeout | undefined
    const limit = new Promise<GuardrailResult>((resolve) => {
      timer = setTimeout(() => {
        commands.abort()
        resolve(block(`The guardrail gave no result in its time limit of ${timeLimit / 1000} seconds.`))
      }, timeLimit)
    })
    try {
      return await Promise.race([answer, limit])
    } finally {
      clearTimeout(timer)
    }
  }

  #saveProgress(): void {
    JsonFile.save(progressFile(this.#folder), this.#progress)
  }

  #saveOutcome(changes: Partial<EngineOutcome>): void {
    Object.assign(this.#outcome, changes)
    JsonFile.save(join(this.#folder, 'outcome.json'), this.#outcome)
  }
}

export function readOutcome(folder: string): EngineOutcome {
  return JSON.parse(readFileSync(join(folder, 'outcome.json'), 'utf8')) as EngineOutcome
}

function loadGuardrail(engineFolder: string, settings: GuardrailSettings): LoadedGuardrail {
  const folder = join(engineFolder, 'files', settings.name)
  mkdirSync(folder, { recursive: true })
  const state = existsSync(stateFile(folder)) ? (JSON.parse(readFileSync(stateFile(folder), 'utf8')) as Record<string, unknown>) : {}
  const builtIn = BUILT_IN[settings.use]
  // The import is a part of the check, so that resume() reads only the files that it needs.
  const check: Guardrail = builtIn ? (event, context) => builtIn.check(event, context) : async (event, context) => (await importGuardrail(settings))(event, context)
  return { ...settings, folder, state, check }
}

async function importGuardrail({ use }: GuardrailSettings): Promise<Guardrail> {
  const module = (await import(pathToFileURL(use).href)) as { default?: unknown }
  if (typeof module.default !== 'function') throw new Error(`${use} has no function as its default export.`)
  return module.default as Guardrail
}

function progressFile(folder: string): string {
  return join(folder, 'progress.json')
}

/** Next to the folder of the guardrail, so that a guardrail cannot replace it by accident. */
function stateFile(folder: string): string {
  return `${folder}.state.json`
}

function toResult(failures: GuardrailFailure[]): GuardrailResult {
  return failures.length > 0 ? block(describe(failures)) : ALLOW
}

function describe(failures: GuardrailFailure[]): string {
  return failures.map(({ name, reason }) => `Guardrail "${name}": ${reason}`).join('\n\n')
}
