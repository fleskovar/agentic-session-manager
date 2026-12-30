import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'

// Node loads this file before the command. It kills the process before the file change with the number STOP_AT.

const CHANGES = ['appendFileSync', 'cpSync', 'mkdirSync', 'mkdtempSync', 'renameSync', 'rmSync', 'rmdirSync', 'writeFileSync'] as const
const stopAt = Number(process.env.STOP_AT)
let count = 0

for (const name of CHANGES) {
  const original = fs[name] as (...args: unknown[]) => unknown
  Object.assign(fs, {
    [name]: (...args: unknown[]) => {
      count += 1
      if (count === stopAt) process.kill(process.pid, 'SIGKILL')
      return original(...args)
    },
  })
}
syncBuiltinESMExports()
