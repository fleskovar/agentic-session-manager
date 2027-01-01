import { spawnSync } from 'node:child_process'

/** A process and all processes that it started. */
export class ProcessTree {
  readonly #pid: number

  constructor(pid: number) {
    this.#pid = pid
  }

  /** Ends all of them immediately. A process gets no time to save anything. */
  kill(): void {
    // The list comes first: after the death of a process, nothing tells which processes it started.
    for (const pid of this.#pids()) {
      try {
        process.kill(pid, 'SIGKILL')
      } catch {
        // The process ended already.
      }
    }
  }

  /** The first process comes first, so that it starts no new process after the list. */
  #pids(): number[] {
    const { stdout } = spawnSync('ps', ['-A', '-o', 'pid=,ppid='], { encoding: 'utf8' })
    const parents = stdout.trim().split('\n').map((line) => line.trim().split(/\s+/).map(Number))
    const pids = [this.#pid]
    // The loop also visits the processes that it adds.
    for (const pid of pids) pids.push(...parents.flatMap(([child, parent]) => (child !== undefined && parent === pid ? [child] : [])))
    return pids
  }
}
