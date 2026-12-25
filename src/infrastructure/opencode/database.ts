import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { stateFolder } from '../state.ts'

const POLL_MS = 100
/** After this time, the process that created the lock is probably dead. */
const LOCK_LIFETIME_MS = 30_000

/**
 * OpenCode can fail when two processes create its database at the same time (observed with version 2.6.7). Thus one
 * process creates it, and the other processes wait. An existing database costs nothing.
 */
export async function prepareDatabase(openCode: string, version: string): Promise<void> {
  const home = createHash('sha256').update(process.env.XDG_DATA_HOME || homedir()).digest('hex').slice(0, 12)
  const marker = join(stateFolder('opencode'), `${version}-${home}`)
  const lock = `${marker}.lock`
  while (!existsSync(marker)) {
    if (createLock(lock)) {
      try {
        // "--standalone" prevents the start of the background service. A failure shows again when the session starts.
        spawnSync(openCode, ['session', 'list', '--standalone'], { stdio: 'ignore', timeout: LOCK_LIFETIME_MS })
        writeFileSync(marker, '')
      } finally {
        rmSync(lock, { recursive: true, force: true })
      }
      return
    }
    await sleep(POLL_MS)
  }
}

function createLock(lock: string): boolean {
  try {
    mkdirSync(lock)
    return true
  } catch {
    const status = statSync(lock, { throwIfNoEntry: false })
    if (status && Date.now() - status.mtimeMs > LOCK_LIFETIME_MS) rmSync(lock, { recursive: true, force: true })
    return false
  }
}
