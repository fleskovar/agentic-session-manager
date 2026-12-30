import { DatabaseSync } from 'node:sqlite'
import { setTimeout as sleep } from 'node:timers/promises'

const SQLITE_BUSY = 5
const POLL_MS = 50

/** Lets one process at a time do a long action. The system releases the lock when a process stops, so the lock has no time limit. */
export class ProcessLock {
  readonly #file: string

  /** The file stays after the action, because a different process can wait for it. */
  constructor(file: string) {
    this.#file = file
  }

  /** Waits until no other process has the lock. `onWait` runs one time, before the wait. */
  async run<Result>(action: () => Promise<Result>, onWait: () => void = () => {}): Promise<Result> {
    const database = new DatabaseSync(this.#file, { timeout: 0 })
    try {
      if (!this.#take(database)) {
        onWait()
        while (!this.#take(database)) await sleep(POLL_MS)
      }
      return await action()
    } finally {
      database.close()
    }
  }

  /** The file has no data, so it needs no journal file. */
  #take(database: DatabaseSync): boolean {
    try {
      database.exec('PRAGMA journal_mode = MEMORY; BEGIN EXCLUSIVE')
      return true
    } catch (error) {
      if (error instanceof Error && 'errcode' in error && error.errcode === SQLITE_BUSY) return false
      throw error
    }
  }
}
