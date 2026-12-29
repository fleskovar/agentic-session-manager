import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { ALLOW, block, inRunningOrder, isBlocked, priorityOf, StartEvent, StopEvent, ToolEvent, type EngineOutcome, type EngineSettings, type Guardrail, type GuardrailEvent, type GuardrailFailure, type GuardrailResult, type GuardrailSettings } from '../domain/guardrail.ts'
import { BUILT_IN } from '../infrastructure/guardrails/registry.ts'
import { runCommand } from '../infrastructure/guardrails/run-command.ts'

interface LoadedGuardrail extends GuardrailSettings {
  check: Guardrail
  state: Record<string, unknown>
  folder: string
}

/** Runs guardrails. It contains no knowledge of OpenCode, so a different harness can use it. */
export class GuardrailEngine {
  readonly #folder: string
  readonly #settings: EngineSettings
  readonly #guardrails: LoadedGuardrail[]
  readonly #consecutiveBlocks = new Map<string, number>()
  readonly #reportingSessions = new Set<string>()
  readonly #outcome: EngineOutcome = { checked: false, failures: [], counts: {} }

  /** Writes the settings to the session folder and runs the "start" event. */
  static async start(folder: string, settings: EngineSettings): Promise<void> {
    mkdirSync(folder, { recursive: true })
    writeFileSync(join(folder, 'settings.json'), JSON.stringify(settings))
    const engine = await GuardrailEngine.load(folder)
    engine.#saveOutcome({})
    const failures = await engine.#run(new StartEvent())
    if (failures.length > 0) throw new Error(describe(failures))
  }

  static async load(folder: string): Promise<GuardrailEngine> {
    const settings = JSON.parse(readFileSync(join(folder, 'settings.json'), 'utf8')) as EngineSettings
    const guardrails = await Promise.all(settings.guardrails.map((guardrail) => loadGuardrail(folder, guardrail)))
    return new GuardrailEngine(folder, settings, inRunningOrder(guardrails))
  }

  private constructor(folder: string, settings: EngineSettings, guardrails: LoadedGuardrail[]) {
    this.#folder = folder
    this.#settings = settings
    this.#guardrails = guardrails
  }

  /** True while the agent writes its last report, after too many blocks. */
  isReporting(session: string): boolean {
    return this.#reportingSessions.has(session)
  }

  /** A block tells the agent to continue, with the reason as its next message. */
  async stop(session: string): Promise<GuardrailResult> {
    if (this.#reportingSessions.delete(session)) return ALLOW

    const failures = await this.#run(new StopEvent())
    const failed = new Set(failures.map(({ name }) => name))
    for (const guardrail of this.#guardrails) {
      // Its last result stays valid, because it did not run.
      if (this.#mustWait(guardrail, failures)) continue
      const { name } = guardrail
      const key = `${session} ${name}`
      this.#consecutiveBlocks.set(key, failed.has(name) ? (this.#consecutiveBlocks.get(key) ?? 0) + 1 : 0)
    }
    this.#saveOutcome({ checked: true, failures })
    if (failures.length === 0) return ALLOW

    const exhausted = this.#guardrails.filter(({ name, maxBlocks }) => (this.#consecutiveBlocks.get(`${session} ${name}`) ?? 0) > maxBlocks)
    if (exhausted.length === 0) return block(describe(failures))

    for (const { name } of this.#guardrails) this.#consecutiveBlocks.delete(`${session} ${name}`)
    this.#reportingSessions.add(session)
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
    try {
      const result = await check(event, { project, options, state, folder, tools, run: (text, commandOptions) => runCommand(text, project, commandOptions) })
      if (result?.verdict === 'allow') return ALLOW
      return block((result && isBlocked(result) && result.reason) || 'The guardrail did not return "allow" or a reason to block.')
    } catch (error) {
      return block(`The guardrail has an error: ${error instanceof Error ? error.message : String(error)}`)
    } finally {
      writeFileSync(stateFile(folder), JSON.stringify(state))
    }
  }

  #saveOutcome(changes: Partial<EngineOutcome>): void {
    Object.assign(this.#outcome, changes)
    writeFileSync(join(this.#folder, 'outcome.json'), JSON.stringify(this.#outcome))
  }
}

export function readOutcome(folder: string): EngineOutcome {
  return JSON.parse(readFileSync(join(folder, 'outcome.json'), 'utf8')) as EngineOutcome
}

async function loadGuardrail(engineFolder: string, settings: GuardrailSettings): Promise<LoadedGuardrail> {
  const folder = join(engineFolder, 'files', settings.name)
  mkdirSync(folder, { recursive: true })
  const state = existsSync(stateFile(folder)) ? (JSON.parse(readFileSync(stateFile(folder), 'utf8')) as Record<string, unknown>) : {}
  const builtIn = BUILT_IN[settings.use]
  const check: Guardrail = builtIn ? (event, context) => builtIn.check(event, context) : await importGuardrail(settings)
  return { ...settings, folder, state, check }
}

async function importGuardrail({ name, use }: GuardrailSettings): Promise<Guardrail> {
  const module = (await import(pathToFileURL(use).href)) as { default?: unknown }
  if (typeof module.default !== 'function') throw new Error(`The guardrail "${name}" has no function as its default export: ${use}`)
  return module.default as Guardrail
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
