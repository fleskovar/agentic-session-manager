#!/usr/bin/env node
// Prints the text of an OpenCode conversation. Usage: node read-conversation.mjs <id>
import { spawnSync } from 'node:child_process'
import { basename } from 'node:path'

/** In characters, for the input of a tool call. */
const MAX_INPUT_LENGTH = 200

class Conversation {
  #title
  #messages

  constructor({ info, messages }) {
    this.#title = info.title
    this.#messages = messages
  }

  static load(id) {
    // Without --standalone, OpenCode starts a service that continues after this command.
    const { error, status, stdout, stderr } = spawnSync('opencode', ['session', 'export', id, '--standalone'], { encoding: 'utf8', maxBuffer: Infinity })
    if (error) throw new Error(`Cannot run opencode: ${error.message}. Install OpenCode, or add it to PATH.`)
    if (status !== 0) throw new Error(`OpenCode cannot export the conversation ${id}. Possibly it ran on a different computer, or a person deleted it.\n${stderr.trim()}`)
    return new Conversation(JSON.parse(stdout))
  }

  toString() {
    return [`# ${this.#title}`, ...this.#messages.flatMap((message) => this.#section(message))].join('\n\n')
  }

  #section({ type, text, content = [], time }) {
    const body = type === 'user' ? text : type === 'assistant' ? content.map((part) => this.#part(part)).filter(Boolean).join('\n') : ''
    return body ? [`## ${type === 'user' ? 'Person' : 'Agent'}, ${new Date(time.created).toISOString()}\n\n${body}`] : []
  }

  /** The result of a tool can be very long, and it is not a part of the text. */
  #part({ type, text, name, state }) {
    if (type === 'text') return text
    if (type !== 'tool') return ''
    const input = JSON.stringify(state.input) ?? ''
    const shortInput = input.length > MAX_INPUT_LENGTH ? `${input.slice(0, MAX_INPUT_LENGTH)}...` : input
    const failure = state.status === 'error' ? ' (failed)' : ''
    const child = state.metadata?.sessionID ? ` -> ${state.metadata.sessionID}` : ''
    return `- ${name}: ${shortInput}${failure}${child}`
  }
}

const [id] = process.argv.slice(2)
try {
  if (!id) throw new Error(`Usage: node ${basename(import.meta.filename)} <id>`)
  console.log(`${Conversation.load(id)}`)
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}
