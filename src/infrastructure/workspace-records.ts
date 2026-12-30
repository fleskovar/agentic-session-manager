import { existsSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import type { WorkspaceRecord } from '../domain/workspace.ts'
import { JsonFile } from './json-file.ts'
import { folderId } from './state.ts'

/** The record of the workspace session of one checkout. */
export class WorkspaceRecords {
  static readonly fileName = 'record.json'
  /** The data of this checkout. It is outside the project, so git and the other tools of the project do not see it. */
  readonly folder: string

  constructor(checkout: string) {
    this.folder = join(homedir(), '.asm/claude', folderId(checkout))
  }

  active(): WorkspaceRecord | undefined {
    return existsSync(this.#file) ? this.#read(this.#file) : undefined
  }

  /** The active sessions of all checkouts on this computer. */
  all(): WorkspaceRecord[] {
    const all = dirname(this.folder)
    if (!existsSync(all)) return []
    return readdirSync(all).map((name) => join(all, name, WorkspaceRecords.fileName)).filter(existsSync).map((file) => this.#read(file))
  }

  save(record: WorkspaceRecord): void {
    JsonFile.save(this.#file, record)
  }

  remove(): void {
    rmSync(this.#file)
  }

  get #file(): string {
    return join(this.folder, WorkspaceRecords.fileName)
  }

  #read(file: string): WorkspaceRecord {
    return JSON.parse(readFileSync(file, 'utf8')) as WorkspaceRecord
  }
}
