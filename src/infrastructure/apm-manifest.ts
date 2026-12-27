import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseDocument, type Document } from 'yaml'
import { UserError } from '../domain/user-error.ts'

interface ManifestContent {
  /** apm also accepts one text with commas, and the key "target". */
  targets?: string | string[]
  target?: string | string[]
  dependencies?: { apm?: unknown[] | null } | null
}

/** The file apm.yml of a project. A change keeps the comments. */
export class ApmManifest {
  readonly #file: string

  constructor(folder: string) {
    this.#file = join(folder, 'apm.yml')
  }

  /** The paths and the names of the packages. */
  packages(): string[] {
    return (this.#content().dependencies?.apm ?? []).filter((entry) => typeof entry === 'string')
  }

  targets(): string[] {
    const { targets, target } = this.#content()
    return [targets ?? target ?? []].flat().flatMap((text) => text.split(',')).map((name) => name.trim()).filter(Boolean)
  }

  setTargets(targets: string[]): void {
    const document = this.#document()
    document.delete('target')
    document.set('targets', targets)
    writeFileSync(this.#file, document.toString())
  }

  #content(): ManifestContent {
    return (this.#document().toJS() ?? {}) as ManifestContent
  }

  #document(): Document {
    const document = parseDocument(existsSync(this.#file) ? readFileSync(this.#file, 'utf8') : '')
    const [error] = document.errors
    if (error) throw new UserError(`Cannot read ${this.#file}: ${error.message}`)
    return document
  }
}
