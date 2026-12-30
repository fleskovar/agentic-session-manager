import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { UserError } from '../domain/user-error.ts'
import type { JsonEdit } from '../domain/workspace.ts'
import type { FileLock } from './file-lock.ts'

type JsonObject = Record<string, unknown>

/** A JSON file that a person and other programs also change. This class writes only the values of its edits. */
export class JsonFile {
  readonly #path: string
  /** The lock that the other programs use for this file. */
  readonly #lock?: FileLock

  constructor(path: string, lock?: FileLock) {
    this.#path = path
    this.#lock = lock
  }

  /** Writes a file of the tool itself in one step, so that no process reads a part of it. */
  static save(path: string, content: unknown): void {
    const next = `${path}.next`
    writeFileSync(next, JSON.stringify(content, null, 2))
    renameSync(next, path)
  }

  valueAt(path: readonly string[]): unknown {
    return this.#valueIn(this.#read(), path)
  }

  /** Describes a change of the present file. It writes nothing. */
  edit(path: string[], value: unknown, isListEntry: boolean): JsonEdit {
    const content = this.#read()
    const parents = path.slice(1).map((_, index) => path.slice(0, index + 1))
    const wrong = parents.find((parent) => !this.#isObject(this.#valueIn(content, parent) ?? {}))
    if (wrong) throw new UserError(`${this.#path} is not valid: "${wrong.join('.')}" must be an object.`)
    const earlier = this.#valueIn(content, path)
    if (isListEntry && earlier !== undefined && !Array.isArray(earlier)) throw new UserError(`${this.#path} is not valid: "${path.join('.')}" must be a list.`)
    const existingParents = parents.filter((parent) => this.#valueIn(content, parent) !== undefined).length
    return { file: this.#path, path, value, isListEntry, earlier, existingParents }
  }

  async apply(edits: readonly JsonEdit[]): Promise<void> {
    await this.#change((content) => {
      for (const { path, value, isListEntry } of edits) {
        const present = this.#valueIn(content, path)
        this.#setValue(content, path, isListEntry ? [...(Array.isArray(present) ? present : []), value] : value)
      }
    })
  }

  /** Puts the earlier values back. Returns the edits whose value a person changed. These values stay. */
  async undo(edits: readonly JsonEdit[]): Promise<JsonEdit[]> {
    const changedByPerson: JsonEdit[] = []
    await this.#change((content) => {
      for (const edit of edits.toReversed()) {
        const present = this.#valueIn(content, edit.path)
        const index = edit.isListEntry && Array.isArray(present) ? present.findIndex((entry) => isDeepStrictEqual(entry, edit.value)) : -1
        if (index >= 0) this.#restoreList(content, edit, (present as unknown[]).toSpliced(index, 1))
        else if (!edit.isListEntry && isDeepStrictEqual(present, edit.value)) this.#setValue(content, edit.path, edit.earlier, edit.existingParents)
        // After a crash, some edits were never written.
        else if (!isDeepStrictEqual(present, edit.earlier)) changedByPerson.push(edit)
      }
    })
    return changedByPerson
  }

  async #change(action: (content: JsonObject) => void): Promise<void> {
    // The lock is a folder beside the file.
    mkdirSync(dirname(this.#path), { recursive: true })
    const change = () => {
      // A process that stopped can leave this file. It has the private values of the person.
      rmSync(this.#nextFile(), { force: true })
      const before = this.#read()
      const after = structuredClone(before)
      action(after)
      if (!isDeepStrictEqual(before, after)) this.#write(after)
    }
    if (this.#lock) await this.#lock.run(change)
    else change()
  }

  #read(): JsonObject {
    if (!existsSync(this.#path)) return {}
    let content: unknown
    try {
      content = JSON.parse(readFileSync(this.#path, 'utf8'))
    } catch (error) {
      throw new UserError(`${this.#path} is not valid JSON. Correct it first: ${error instanceof Error ? error.message : error}`, { cause: error })
    }
    if (typeof content !== 'object' || content === null || Array.isArray(content)) throw new UserError(`${this.#path} is not valid: it must contain a JSON object.`)
    return content as JsonObject
  }

  /** Replaces the file in one step, so that no program reads a part of it. A file without content goes away. */
  #write(content: JsonObject): void {
    const exists = existsSync(this.#path)
    const file = this.#realFile()
    if (Object.keys(content).length === 0) {
      rmSync(file, { force: true })
      return
    }
    const next = this.#nextFile()
    writeFileSync(next, `${JSON.stringify(content, null, 2)}\n`, { mode: exists ? statSync(file).mode : 0o600 })
    renameSync(next, file)
  }

  /** The file can be a link into a folder with the settings of a person. */
  #realFile(): string {
    return existsSync(this.#path) ? realpathSync(this.#path) : this.#path
  }

  #nextFile(): string {
    return `${this.#realFile()}.asm-next`
  }

  #isObject(value: unknown): value is JsonObject {
    return typeof value === 'object' && value !== null && !Array.isArray(value)
  }

  #valueIn(content: JsonObject, path: readonly string[]): unknown {
    return path.reduce<unknown>((value, key) => (this.#isObject(value) && Object.hasOwn(value, key) ? value[key] : undefined), content)
  }

  /** Creates the objects on the path. An undefined value deletes the key, and then each empty object on the path after the first `existingParents`. */
  #setValue(content: JsonObject, [key = '', ...rest]: readonly string[], value: unknown, existingParents = 0): void {
    if (rest.length > 0) {
      const child = this.#isObject(content[key]) ? content[key] : {}
      this.#setValue(child, rest, value, existingParents - 1)
      if (value === undefined && existingParents <= 0 && Object.keys(child).length === 0) delete content[key]
      else content[key] = child
    } else if (value === undefined) delete content[key]
    else content[key] = value
  }

  /** An empty list stays when the person had an empty list. */
  #restoreList(content: JsonObject, { path, earlier, existingParents }: JsonEdit, list: unknown[]): void {
    this.#setValue(content, path, list.length === 0 && earlier === undefined ? undefined : list, existingParents)
  }
}
