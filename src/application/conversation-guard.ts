import { existsSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { isBlocked, ToolEvent, type EngineSettings, type GuardrailEvent, type GuardrailResult } from '../domain/guardrail.ts'
import { PermissionRules } from '../domain/permission-rules.ts'
import type { PermissionEffect, PermissionRule } from '../domain/session.ts'
import type { WorkspaceRecord } from '../domain/workspace.ts'
import type { HookCall, PermissionTarget } from '../infrastructure/claude/hook-call.ts'
import { ProcessLock } from '../infrastructure/process-lock.ts'
import { Repository } from '../infrastructure/repository.ts'
import { folderId } from '../infrastructure/state.ts'
import { WorkspaceRecords } from '../infrastructure/workspace-records.ts'
import { GuardrailEngine } from './guardrail-engine.ts'
import type { PermissionAnswer } from './permission-gate.ts'
import { mainProjectFolder, workspaceFolder } from './worktree.ts'

/** The folder with the records of each conversation, in the folder of the workspace session. */
const CONVERSATIONS = 'conversations'
/** The engine folder has this file after its "start" guardrails passed. */
const STARTED = 'started'

export interface HookPlace {
  /** The checkout whose workspace session installed the hook. */
  checkout: string
  /** The folder where the person started Claude Code. */
  startFolder: string
}

/** Answers one hook of Claude Code with the permission rules and the guardrails of the workspace session. */
export class ConversationGuard {
  readonly #place: HookPlace
  readonly #call: HookCall

  constructor(place: HookPlace, call: HookCall) {
    this.#place = place
    this.#call = call
  }

  async answer(): Promise<PermissionAnswer> {
    try {
      return this.#hasOtherHook() ? { effect: 'allow' } : await this.#check()
    } catch (error) {
      const message = `The guardrails cannot run.\n${error instanceof Error ? error.message : error}`
      // A block of the last hook starts the agent again. Without a guardrail that counts the blocks, this has no end.
      return { effect: this.#call.isEnd() ? 'allow' : 'deny', message }
    }
  }

  /** Claude Code starts the hooks of the main checkout and those of a worktree. The session of the start folder has priority. */
  #hasOtherHook(): boolean {
    const { checkout, startFolder } = this.#place
    const start = existsSync(startFolder) ? realpathSync(startFolder) : startFolder
    return start !== checkout && new WorkspaceRecords(start).active() !== undefined
  }

  async #check(): Promise<PermissionAnswer> {
    const workspace = this.#workspace()
    const permission = this.#checkRules(workspace)
    if (permission.effect === 'deny') return permission
    const answer = await this.#checkGuardrails(workspace)
    // A person must not get a question about a call that a guardrail refuses.
    return answer.effect === 'allow' && permission.effect === 'ask' ? permission : answer
  }

  /** The strictest rule for a part of the call decides. "allow" approves nothing, because Claude Code then uses its own permissions. */
  #checkRules({ sessionType, permissions, protection, engine }: WorkspaceRecord): PermissionAnswer {
    const changes = this.#targetsWith('deny', protection, this.#call.resources())
    if (changes) return { effect: 'deny', message: `Only a person can change the active session type and its files. asm refuses this call: ${changes}.` }
    const targets = this.#call.resources(engine.project)
    const refused = this.#targetsWith('deny', permissions, targets)
    if (refused) return { effect: 'deny', message: `The session type "${sessionType}" refuses this call: ${refused}. Do the work in a different way.` }
    const questions = this.#targetsWith('ask', permissions, targets)
    if (questions) return { effect: 'ask', message: `The session type "${sessionType}" needs your approval for this call: ${questions}.` }
    return { effect: 'allow' }
  }

  /** The parts of the call that get this effect from the rules, as text. */
  #targetsWith(effect: PermissionEffect, rules: PermissionRule[], targets: PermissionTarget[]): string {
    const permissions = new PermissionRules(rules)
    return targets.filter(({ action, resource }) => permissions.effectFor(action, resource) === effect).map(({ action, resource }) => `${action} ${resource}`).join(', ')
  }

  async #checkGuardrails({ folder, engine }: WorkspaceRecord): Promise<PermissionAnswer> {
    const event = this.#call.event()
    const conversation = join(folder, CONVERSATIONS, this.#call.conversation())
    const engineFolder = join(conversation, folderId(engine.project))
    const mustStart = !existsSync(join(engineFolder, STARTED)) && engine.guardrails.some(({ hooks }) => hooks.includes('start'))
    if (!mustStart && !engine.guardrails.some((guardrail) => event?.starts(guardrail))) return { effect: 'allow' }
    mkdirSync(conversation, { recursive: true })
    // Claude Code starts the hooks of parallel tool calls at the same time.
    return new ProcessLock(join(conversation, 'lock')).run(async () => {
      // OpenCode also runs in the project folder.
      process.chdir(engine.project)
      if (!existsSync(join(engineFolder, STARTED))) await this.#start(engineFolder, engine)
      return event ? this.#run(GuardrailEngine.resume(engineFolder), event) : { effect: 'allow' }
    })
  }

  /** The workspace session for the folder where the agent works now, and the project folder there. */
  #workspace(): WorkspaceRecord {
    const { checkout } = this.#place
    const record = new WorkspaceRecords(checkout).active()
    if (!record) throw new Error(`The record of the session type for ${checkout} is missing. Run "asm claude session new" there again.`)
    const folder = this.#call.folder()
    const root = existsSync(folder) ? new Repository(folder).root() : undefined
    // The agent can also work in a different repository. The checkout stays the subject of the guardrails then.
    if (!root || root === checkout || mainProjectFolder(root) !== record.repository) return record
    const own = new WorkspaceRecords(root).active()
    return own ?? { ...record, engine: { ...record.engine, project: workspaceFolder(record.engine.project, root) } }
  }

  /** Each hook tries again until the "start" guardrails pass. */
  async #start(folder: string, settings: EngineSettings): Promise<void> {
    rmSync(folder, { recursive: true, force: true })
    await GuardrailEngine.start(folder, settings)
    writeFileSync(join(folder, STARTED), '')
  }

  async #run(engine: GuardrailEngine, event: GuardrailEvent): Promise<PermissionAnswer> {
    if (event instanceof ToolEvent) {
      const { hook, tool, input } = event
      return this.#toAnswer(await (hook === 'before-tool' ? engine.beforeTool(tool, input) : engine.afterTool(tool, input)))
    }
    const conversation = this.#call.conversation()
    if (this.#call.isNewAnswer()) engine.restart(conversation)
    const failures = engine.failures(conversation)
    const answer = this.#toAnswer(await engine.stop(conversation))
    if (failures.length === 0) return answer
    return { ...answer, message: `The agent stopped, but these guardrails fail:\n${failures.map(({ name, reason }) => `- ${name}: ${reason}`).join('\n')}` }
  }

  #toAnswer(result: GuardrailResult): PermissionAnswer {
    return isBlocked(result) ? { effect: 'deny', message: result.reason } : { effect: 'allow' }
  }
}
