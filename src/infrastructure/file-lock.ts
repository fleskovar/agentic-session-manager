import { mkdirSync, rmSync, statSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'

const POLL_MS = 100
/** After this time, the process that created the lock is probably dead. An action must be shorter. */
export const LOCK_LIFETIME_MS = 30_000

/** Lets one process at a time do an action. */
export class FileLock {
  readonly #folder: string

  /** `folder` must not exist, and the folder that contains it must exist. */
  constructor(folder: string) {
    this.#folder = folder
  }

  /** Waits until no other process has the lock. */
  async run(action: () => void): Promise<void> {
    while (!this.#create()) await sleep(POLL_MS)
    try {
      action()
    } finally {
      rmSync(this.#folder, { recursive: true, force: true })
    }
  }

  #create(): boolean {
    try {
      mkdirSync(this.#folder)
      return true
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) throw error
      const status = statSync(this.#folder, { throwIfNoEntry: false })
      if (status && Date.now() - status.mtimeMs > LOCK_LIFETIME_MS) rmSync(this.#folder, { recursive: true, force: true })
      return false
    }
  }
}
