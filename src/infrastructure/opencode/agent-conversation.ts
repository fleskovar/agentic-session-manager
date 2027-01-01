import type { ChildProcess } from 'node:child_process'
import { setTimeout as sleep } from 'node:timers/promises'
import type { AgentConnection } from '../../domain/agent-connection.ts'
import { ProcessTree } from '../process-tree.ts'
import type { ModelReference } from './text-model.ts'

const POLL_MS = 250
/** The server gets this time to stop its processes before the tool kills it. */
const STOP_TIME_MS = 10_000

/** What a new conversation needs. */
export interface ConversationStart {
  /** The folder where the agent works. */
  directory: string
  model: ModelReference
  prompt: string
}

/** The part of a conversation that this tool reads. */
interface ConversationState {
  id: string
  /** How the last work of the agent ended. */
  outcome?: 'succeeded' | 'failed' | 'interrupted'
}

/** The conversation of a ticket in its private server. */
export class AgentConversation {
  readonly connection: AgentConnection
  readonly #server: ChildProcess

  private constructor(server: ChildProcess, connection: AgentConnection) {
    this.#server = server
    this.connection = connection
  }

  /** Creates the conversation and gives the agent its first prompt. */
  static async start(server: ChildProcess, address: Omit<AgentConnection, 'conversation'>, { directory, model, prompt }: ConversationStart): Promise<AgentConversation> {
    const draft = new AgentConversation(server, { ...address, conversation: '' })
    try {
      const { id } = await draft.#request<ConversationState>('POST', '/api/session', { location: { directory }, model })
      const conversation = new AgentConversation(server, { ...address, conversation: id })
      await conversation.send(prompt)
      return conversation
    } catch (error) {
      draft.kill()
      throw error
    }
  }

  /** The agent gets the text after its present command, and an agent without work starts again. */
  async send(text: string): Promise<void> {
    await this.#request('POST', this.#path('prompt'), { text, delivery: 'steer' })
  }

  /** Stops the present command of the agent. Then the agent gets the text. */
  async interrupt(text: string): Promise<void> {
    await this.send(text)
    await this.#request('POST', this.#path('interrupt?resume=true'))
  }

  /** True while the agent or a check of its work runs. */
  async isWorking(): Promise<boolean> {
    return this.connection.conversation in await this.#request<Record<string, unknown>>('GET', '/api/session/active')
  }

  /** Waits until the agent has no more work, or until the signal. Returns the exit code of the session: 0 after a normal end. */
  async wait(signal?: AbortSignal): Promise<number> {
    while (this.#isRunning() && !signal?.aborted) {
      // A request can fail while the server is busy. Only the end of the server is an error.
      const state = await this.#endState().catch(() => undefined)
      if (state) return state.outcome === 'succeeded' ? 0 : 1
      await sleep(POLL_MS, undefined, { signal }).catch(() => {})
    }
    return 1
  }

  /** Stops the server. It gets a short time to end the commands of the agent. */
  async stop(): Promise<void> {
    if (!this.#isRunning()) return
    const ended = new Promise((resolve) => this.#server.once('exit', resolve))
    const timer = setTimeout(() => this.kill(), STOP_TIME_MS)
    this.#server.kill('SIGTERM')
    await ended
    clearTimeout(timer)
  }

  /** Ends the server and all commands of the agent immediately. */
  kill(): void {
    if (this.#isRunning() && this.#server.pid !== undefined) new ProcessTree(this.#server.pid).kill()
  }

  #isRunning(): boolean {
    return this.#server.exitCode === null && this.#server.signalCode === null
  }

  /** Returns nothing while the agent works. */
  async #endState(): Promise<ConversationState | undefined> {
    if (await this.isWorking()) return undefined
    const state = await this.#request<ConversationState>('GET', this.#path())
    // A message can arrive between the two answers.
    return state.outcome && !await this.isWorking() ? state : undefined
  }

  #path(action = ''): string {
    return ['/api/session', this.connection.conversation, action].filter(Boolean).join('/')
  }

  /** The types agree with the version of OpenCode that this tool contains. */
  async #request<Result>(method: 'GET' | 'POST', path: string, body?: object): Promise<Result> {
    const { url, password } = this.connection
    const authorization = `Basic ${Buffer.from(`opencode:${password}`).toString('base64')}`
    const response = await fetch(url + path, { method, headers: { authorization, 'content-type': 'application/json' }, body: body && JSON.stringify(body) })
    const text = await response.text()
    if (!response.ok) throw new Error(`OpenCode answered with the status ${response.status} to "${method} ${path}": ${text.slice(0, 500)}`)
    return (text === '' ? undefined : (JSON.parse(text) as { data: unknown }).data) as Result
  }
}
