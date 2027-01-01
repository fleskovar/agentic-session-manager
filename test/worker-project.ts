import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { FakeModel } from './fake-model.ts'
import { createSessionProject } from './session-project.ts'

/** Gives the tickets of tickets.json one time, lists the tickets of queue.json, and writes each other call to calls.jsonl.
 * With slow-fail.json, a failed ticket needs 2 seconds, and then this file becomes queue.json. */
const PROVIDER = `
const fs = require('node:fs')
const input = JSON.parse(fs.readFileSync(0, 'utf8'))
const [folder, operation] = process.argv.slice(2)
if (fs.existsSync(folder + '/broken-' + operation)) process.exit(3)
if (operation === 'list') {
  console.log(fs.existsSync(folder + '/queue.json') ? fs.readFileSync(folder + '/queue.json', 'utf8') : '{ "tickets": [] }')
} else if (operation !== 'next') {
  if (operation === 'fail' && fs.existsSync(folder + '/slow-fail.json')) {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2000)
    fs.renameSync(folder + '/slow-fail.json', folder + '/queue.json')
  }
  fs.appendFileSync(folder + '/calls.jsonl', JSON.stringify({ operation, ...input }) + '\\n')
  console.log('{}')
} else {
  const tickets = JSON.parse(fs.readFileSync(folder + '/tickets.json', 'utf8'))
  const ticket = tickets.shift() ?? null
  fs.writeFileSync(folder + '/tickets.json', JSON.stringify(tickets))
  console.log(JSON.stringify({ ticket }))
}
`

/** `run` is a shell command, `help` is a request for help, and `prompt` is a full prompt for the scripted model. */
export type TestTicket = { id: string; run?: string; help?: string; prompt?: string; metadata?: Record<string, unknown>; turns?: number; branch?: { name: string; base: string } }
export type WorkerSetup = { tickets: TestTicket[]; worker?: string; settings?: string; files?: Record<string, string>; modelName?: string; idle?: string }

/** A project with the worker "night". Its provider is a small program that reads a list of tickets. */
export function createWorkerProject(model: FakeModel, { tickets, worker = '', settings, files, modelName, idle = '1s' }: WorkerSetup) {
  const base = createSessionProject(model, { settings, modelName, files: { 'a.txt': 'original\n', ...files } })
  const { project, git } = base
  const board = join(base.temporary, 'board')
  execFileSync('mkdir', ['-p', board])
  writeFileSync(join(board, 'provider.cjs'), PROVIDER)
  writeFileSync(join(board, 'tickets.json'), JSON.stringify(tickets.map(({ id, run, help, prompt, metadata, turns, branch }) => ({ id, title: `Title of ${id}`, prompt: prompt ?? (help ? `HELP ${help}` : `RUN ${run}`), metadata, turns, branch }))))
  const workers = join(project, '.asm/workers')
  execFileSync('mkdir', ['-p', workers])
  writeFileSync(join(workers, 'night.yml'), `session_type: dev
identity: bot
provider: { command: [node, ${join(board, 'provider.cjs')}, ${board}] }
poll_interval: 1s
idle_timeout: ${idle}
${worker}`)
  git('add', '--all')
  git('commit', '--quiet', '--message', 'start')
  const calls = () => {
    const file = join(board, 'calls.jsonl')
    return existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n').map((line) => JSON.parse(line) as Record<string, any>) : []
  }
  const subjects = (branch = 'main') => git('log', '--format=%s', branch).trim().split('\n')
  return { ...base, board, calls, subjects, start: (...options: string[]) => base.agent('run', 'night', ...options) }
}
