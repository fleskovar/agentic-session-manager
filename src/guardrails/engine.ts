import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { cdec } from './cdec.ts'
import { command } from './command.ts'
import { coverageFloor } from './coverage-floor.ts'
import { progressiveTests } from './progressive-tests.ts'
import { protectedFiles } from './protected-files.ts'
import { runCommand } from './run-command.ts'
import { ALLOW, block, type EngineSettings, type Guardrail, type GuardrailEvent, type GuardrailResult, type GuardrailSettings } from './types.ts'

const BUILT_IN: Record<string, Guardrail> = {
  command,
  'protected-files': protectedFiles,
  'coverage-floor': coverageFloor,
  'progressive-tests': progressiveTests,
  cdec,
}

export interface GuardrailFailure {
  name: string
  reason: string
}

/** What the agent must do after the stop guardrails: finish, or continue with a message. */
export type StopDecision = Finish | Continue

export interface Finish {
  action: 'finish'
}

export interface Continue {
  action: 'continue'
  message: string
}

/** The result that the tool reads after OpenCode ends. */
export interface EngineOutcome {
  /** False when the agent finished before the stop guardrails could run. */
  checked: boolean
  failures: GuardrailFailure[]
  counts: Record<string, VerdictCounts>
  /** The reason why the agent cannot do the task. */
  helpRequest?: string
}

/** How often a guardrail gave each verdict. */
export interface VerdictCounts {
  allow: number
  block: number
}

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
    const failures = await engine.#run({ hook: 'start' })
    if (failures.length > 0) throw new Error(describe(failures))
  }

  static async load(folder: string): Promise<GuardrailEngine> {
    const settings = JSON.parse(readFileSync(join(folder, 'settings.json'), 'utf8')) as EngineSettings
    const guardrails = await Promise.all(settings.guardrails.map((guardrail) => loadGuardrail(folder, guardrail)))
    // Protected files come first, so that the other guardrails check the restored files.
    guardrails.sort((a, b) => Number(b.use === 'protected-files') - Number(a.use === 'protected-files'))
    return new GuardrailEngine(folder, settings, guardrails)
  }

  private constructor(folder: string, settings: EngineSettings, guardrails: LoadedGuardrail[]) {
    this.#folder = folder
    this.#settings = settings
    this.#guardrails = guardrails
  }

  get canAskForHelp(): boolean {
    return this.#settings.canAskForHelp
  }

  /** The work is not complete, so the stop guardrails do not check it. */
  requestHelp(reason: string): void {
    this.#saveOutcome({ checked: true, helpRequest: reason })
  }

  async stop(session: string): Promise<StopDecision> {
    if (this.#outcome.helpRequest || this.#reportingSessions.delete(session)) return { action: 'finish' }

    const failures = await this.#run({ hook: 'stop' })
    const failed = new Set(failures.map(({ name }) => name))
    for (const { name } of this.#guardrails) {
      const key = `${session} ${name}`
      this.#consecutiveBlocks.set(key, failed.has(name) ? (this.#consecutiveBlocks.get(key) ?? 0) + 1 : 0)
    }
    this.#saveOutcome({ checked: true, failures })
    if (failures.length === 0) return { action: 'finish' }

    const exhausted = this.#guardrails.filter(({ name, maxBlocks }) => (this.#consecutiveBlocks.get(`${session} ${name}`) ?? 0) > maxBlocks)
    if (exhausted.length === 0) return { action: 'continue', message: describe(failures) }

    for (const { name } of this.#guardrails) this.#consecutiveBlocks.delete(`${session} ${name}`)
    this.#reportingSessions.add(session)
    return { action: 'continue', message: `${describe(failures)}\n\nYou reached the maximum number of attempts for: ${exhausted.map(({ name }) => name).join(', ')}. Do not change more files. Write a short report: what fails, what you tried, and what a person must decide or correct.` }
  }

  /** Records that the agent became idle and that the guardrails did not check the result. */
  skipStop(): void {
    this.#saveOutcome({ checked: false })
  }

  async beforeTool(tool: string, input: unknown): Promise<GuardrailResult> {
    return toResult(await this.#run({ hook: 'before-tool', tool, input }))
  }

  async afterTool(tool: string, input: unknown): Promise<GuardrailResult> {
    return toResult(await this.#run({ hook: 'after-tool', tool, input }))
  }

  async #run(event: GuardrailEvent): Promise<GuardrailFailure[]> {
    const failures: GuardrailFailure[] = []
    const applicable = this.#guardrails.filter(({ hooks, onlyTools }) => hooks.includes(event.hook) && (!('tool' in event) || !onlyTools || onlyTools.includes(event.tool)))
    // One at a time: a guardrail can change files that the next one reads.
    for (const guardrail of applicable) {
      const result = await this.#check(guardrail, event)
      if (result.verdict === 'block') failures.push({ name: guardrail.name, reason: result.reason })
      const counts = (this.#outcome.counts[guardrail.name] ??= { allow: 0, block: 0 })
      counts[result.verdict] += 1
    }
    if (applicable.length > 0) this.#saveOutcome({})
    return failures
  }

  async #check(guardrail: LoadedGuardrail, event: GuardrailEvent): Promise<GuardrailResult> {
    const { check, state, folder, options } = guardrail
    const { project, tools } = this.#settings
    try {
      const result = await check(event, { project, options, state, folder, tools, run: (text, commandOptions) => runCommand(text, project, commandOptions) })
      if (result?.verdict === 'allow') return ALLOW
      return block(result?.verdict === 'block' && result.reason ? result.reason : 'The guardrail did not return "allow" or a reason to block.')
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
  return { ...settings, folder, state, check: BUILT_IN[settings.use] ?? (await importGuardrail(settings)) }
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
