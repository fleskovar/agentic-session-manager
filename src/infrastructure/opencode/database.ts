import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { FileLock, LOCK_LIFETIME_MS } from '../file-lock.ts'
import { stateFolder } from '../state.ts'

/**
 * OpenCode can fail when two processes create its database at the same time (observed with version 2.6.7). Thus one
 * process creates it, and the other processes wait. An existing database costs nothing.
 */
export async function prepareDatabase(openCode: string, version: string): Promise<void> {
  const home = createHash('sha256').update(process.env.XDG_DATA_HOME || homedir()).digest('hex').slice(0, 12)
  const marker = join(stateFolder('opencode'), `${version}-${home}`)
  if (existsSync(marker)) return
  await new FileLock(`${marker}.lock`).run(() => {
    // A different process created the database while this process waited.
    if (existsSync(marker)) return
    // "--standalone" prevents the start of the background service. A failure shows again when the session starts.
    spawnSync(openCode, ['session', 'list', '--standalone'], { stdio: 'ignore', timeout: LOCK_LIFETIME_MS })
    writeFileSync(marker, '')
  })
}
