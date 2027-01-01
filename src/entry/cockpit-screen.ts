import { spawnSync } from 'node:child_process'
import { stripVTControlCharacters, styleText } from 'node:util'
import { decodePrintableKey, Input, matchesKey, ProcessTerminal, truncateToWidth, TuiAltScreen, wrapTextWithAnsi } from '@earendil-works/pi-tui'
import type { Component } from '@earendil-works/pi-tui'
import type { Cockpit } from '../application/cockpit.ts'
import type { Overview, SquadOverview, WaitingTicket, WorkerOverview } from '../application/overview.ts'
import type { Person } from '../domain/interviewer.ts'
import { UserError } from '../domain/user-error.ts'
import type { StopMode } from '../domain/worker-command.ts'
import type { WorkerRun } from '../domain/worker-run.ts'
import { ScreenText } from './screen-text.ts'
import { SELECTED, SquadView } from './squad-view.ts'
import { WorkerView } from './worker-view.ts'

const REFRESH_MS = 1000
const MAX_NOTE_ROWS = 3

const STOP_TEXTS: Record<StopMode, string> = {
  finish: 'Completes the ticket and then stops',
  park: 'Writes a handover note and then stops',
  kill: 'Stopped, with the changes saved',
}

/** A question that one key answers. */
interface Confirmation {
  question: string
  action: () => void
}

/** The screen in the terminal: it reads the keys, selects the view and asks for a confirmation. */
export class CockpitScreen implements Component {
  readonly #cockpit: Cockpit
  readonly #person: Person
  readonly #squadView = new SquadView()
  readonly #workerView = new WorkerView()
  readonly #tui = new TuiAltScreen(new ProcessTerminal())
  #overview: Overview = { squads: [] }
  #squadIndex = 0
  /** The key of the selected line. */
  #selected = ''
  /** The worker view is open. */
  #isWorkerOpen = false
  /** The result of the last action. */
  #note = ''
  #input: Input | undefined
  #confirmation: Confirmation | undefined
  /** A different program has the terminal. */
  #isSuspended = false
  #close = () => {}

  /** `person` answers the questions of a start. */
  constructor(cockpit: Cockpit, person: Person) {
    this.#cockpit = cockpit
    this.#person = person
  }

  /** Shows the workers until the person closes the screen. The workers continue. */
  async open(squad?: string): Promise<void> {
    this.#overview = this.#cockpit.overview()
    const { squads } = this.#overview
    if (squads.length === 0) throw new UserError('This project has no squad and no worker. To create a squad: asm squad new <name>')
    const isWanted = squad === undefined ? ({ workers }: SquadOverview) => workers.some(({ isActive }) => isActive) : ({ name }: SquadOverview) => name === squad
    const index = squads.findIndex(isWanted)
    if (squad !== undefined && index === -1) throw new UserError(`No squad has the name "${squad}". Available: ${squads.flatMap(({ name }) => name ?? []).join(', ')}.`)
    this.#squadIndex = Math.max(0, index)
    this.#selected = SquadView.keys(this.#squad).find((key) => key.startsWith('worker')) ?? ''
    this.#tui.addChild(this)
    this.#tui.setFocus(this)
    const closed = new Promise<void>((resolve) => { this.#close = resolve })
    this.#tui.start()
    const timer = setInterval(() => this.#refresh(), REFRESH_MS)
    await closed
    clearInterval(timer)
    this.#tui.stop({ preserveScreen: true })
    const active = this.#cockpit.overview().squads.flatMap(({ workers }) => workers).filter(({ isActive }) => isActive).length
    console.log(active === 0 ? 'No worker runs.' : `${ScreenText.count(active, 'worker')} ${active === 1 ? 'continues' : 'continue'}. To see ${active === 1 ? 'it' : 'them'} again: asm cockpit`)
  }

  invalidate(): void {}

  render(width: number): string[] {
    const { rows } = this.#tui.terminal
    const footer = this.#footer(width)
    const size = { width, rows: rows - footer.length }
    const worker = this.#isWorkerOpen ? this.#worker : undefined
    const body = worker ? this.#workerView.render(worker, this.#squad, size) : this.#squadView.render(this.#squad, size, this.#selected)
    const selectedRow = worker ? 0 : body.findIndex((line) => stripVTControlCharacters(line).startsWith(SELECTED))
    const start = Math.max(0, selectedRow - size.rows + 1)
    const visible = body.slice(start, start + size.rows)
    const empty = Array.from({ length: Math.max(0, size.rows - visible.length) }, () => '')
    return [...visible, ...empty, ...footer].map((line) => truncateToWidth(line, width))
  }

  handleInput(data: string): void {
    if (this.#input) this.#input.handleInput(data)
    else if (this.#confirmation) this.#answer(decodePrintableKey(data) ?? data)
    else this.#command(data)
    this.#tui.requestRender()
  }

  get #squad(): SquadOverview {
    const squad = this.#overview.squads[this.#squadIndex] ?? this.#overview.squads[0]
    if (!squad) throw new UserError('This project has no squad and no worker.')
    return squad
  }

  get #worker(): WorkerOverview | undefined {
    return this.#squad.workers.find((worker) => SquadView.workerKey(worker) === this.#selected)
  }

  get #ticket(): WaitingTicket | undefined {
    return this.#squad.needsPerson.find((ticket) => SquadView.ticketKey(ticket) === this.#selected)
  }

  #refresh(): void {
    if (this.#isSuspended) return
    const { name } = this.#squad
    const row = SquadView.keys(this.#squad).indexOf(this.#selected)
    try {
      const overview = this.#cockpit.overview()
      if (overview.squads.length > 0) this.#overview = overview
    } catch (error) {
      // The screen must stay open, because the person can need it to stop an agent.
      this.#note = messageOf(error)
    }
    this.#squadIndex = Math.max(0, this.#overview.squads.findIndex((squad) => squad.name === name))
    const keys = SquadView.keys(this.#squad)
    // The selected line can go away, for example after a resume.
    if (!keys.includes(this.#selected)) this.#selected = keys[Math.min(Math.max(0, row), keys.length - 1)] ?? ''
    this.#tui.requestRender()
  }

  #footer(width: number): string[] {
    if (this.#input) return this.#input.render(width)
    if (this.#confirmation) return wrapTextWithAnsi(styleText('red', this.#confirmation.question), width)
    const note = this.#note ? ScreenText.wrap(this.#note, width, MAX_NOTE_ROWS) : []
    return [...note, ...ScreenText.flow(this.#keys(), width).map((line) => styleText('gray', line))]
  }

  /** Only the keys that have an effect now. */
  #keys(): string[] {
    const worker = this.#worker
    const open = this.#isWorkerOpen ? ['esc back', 'tab next worker'] : []
    const view = this.#isWorkerOpen ? [] : [...(worker ? ['enter open'] : []), ...(this.#overview.squads.length > 1 ? ['tab next squad'] : [])]
    const resume = this.#ticket && !this.#isWorkerOpen ? ['r resume'] : []
    const agent = worker?.isActive && worker.run?.ticket ? ['m message', 'i interrupt + message', 'o open conversation'] : []
    const stop = worker?.isActive ? ['f finish', 'p park', 'k kill'] : []
    const start = worker && !worker.isActive ? ['s start'] : []
    const log = worker?.run ? ['l log'] : []
    const copy = worker?.role ? ['c copy'] : []
    const all = this.#squad.workers.some(({ isActive }) => isActive) && !this.#isWorkerOpen ? ['F P K full squad'] : []
    return [...open, ...view, ...resume, ...agent, ...stop, ...start, ...log, ...copy, ...all, 'q close']
  }

  #answer(key: string): void {
    const action = key === 'y' ? this.#confirmation?.action : undefined
    this.#confirmation = undefined
    this.#note = ''
    action?.()
  }

  #command(data: string): void {
    const key = decodePrintableKey(data) ?? data
    if (key === 'q' || matchesKey(data, 'ctrl+c')) return this.#close()
    this.#note = ''
    if (matchesKey(data, 'up')) return this.#move(-1)
    if (matchesKey(data, 'down')) return this.#move(1)
    if (matchesKey(data, 'tab')) return this.#next()
    if (matchesKey(data, 'escape')) { this.#isWorkerOpen = false; return }
    if (matchesKey(data, 'enter')) { this.#isWorkerOpen = this.#worker !== undefined; return }
    if (key === 'F') return this.#stopAll('finish')
    if (key === 'P') return this.#stopAll('park')
    if (key === 'K') return this.#stopAll('kill')
    if (this.#ticket && !this.#isWorkerOpen) { if (key === 'r') this.#resume(this.#ticket); return }
    if (this.#worker) this.#workerCommand(key, this.#worker)
  }

  #workerCommand(key: string, worker: WorkerOverview): void {
    switch (key) {
      case 'm': return this.#write(worker, false)
      case 'i': return this.#write(worker, true)
      case 'f': return this.#stop([worker], 'finish')
      case 'p': return this.#stop([worker], 'park')
      case 'k': return this.#stop([worker], 'kill')
      case 's': return this.#start(worker)
      case 'c': return this.#copy(worker)
      case 'o': return this.#withRun(worker, ({ id }) => this.#suspend(() => this.#cockpit.openConversation(id)))
      case 'l': return this.#withRun(worker, ({ id }) => this.#suspend(async () => this.#showFile(this.#cockpit.logFile(id))))
    }
  }

  /** Selects the line above or below. In the worker view, this is the previous or the next worker. */
  #move(step: number): void {
    const keys = SquadView.keys(this.#squad).filter((key) => !this.#isWorkerOpen || key.startsWith('worker'))
    this.#selected = keys[Math.min(keys.length - 1, Math.max(0, keys.indexOf(this.#selected) + step))] ?? ''
  }

  #next(): void {
    if (!this.#isWorkerOpen) {
      this.#squadIndex = (this.#squadIndex + 1) % this.#overview.squads.length
      this.#selected = SquadView.keys(this.#squad)[0] ?? ''
      return
    }
    const keys = this.#squad.workers.map(SquadView.workerKey)
    this.#selected = keys[(keys.indexOf(this.#selected) + 1) % keys.length] ?? ''
  }

  #write(worker: WorkerOverview, interrupt: boolean): void {
    if (!worker.isActive || !worker.run?.ticket) { this.#note = `${worker.agent} has no ticket now, so it cannot read a message.`; return }
    const { id } = worker.run
    this.#readText(`${interrupt ? 'Interrupt' : 'Message to'} ${worker.agent}: `, (text) => {
      if (!text) return
      this.#act('', async () => {
        this.#cockpit.sendMessage(id, text, interrupt)
        return interrupt ? `${worker.agent} stops its command and reads the message.` : `${worker.agent} reads the message after its present command.`
      })
    })
  }

  #resume({ id }: WaitingTicket): void {
    this.#readText(`Resume ${id}. Message for the next agent (optional): `, (text) => {
      this.#act(`Returns ${id} to the queue.`, async () => {
        await this.#cockpit.resume(this.#squad.name, id, text)
        return `${id} is in the queue again.`
      })
    })
  }

  #stopAll(mode: StopMode): void {
    this.#stop(this.#squad.workers.filter(({ isActive }) => isActive), mode)
  }

  #stop(workers: WorkerOverview[], mode: StopMode): void {
    const runs = workers.flatMap(({ run, isActive }) => (run && isActive ? [run] : []))
    if (runs.length === 0) { this.#note = 'No worker runs here.'; return }
    const names = runs.map(({ agent }) => agent).join(', ')
    const action = () => this.#act(mode === 'kill' ? `Kills ${names}.` : '', async () => {
      await Promise.all(runs.map(({ id }) => this.#cockpit.stop(id, mode)))
      return `${STOP_TEXTS[mode]}: ${names}`
    })
    if (mode === 'kill') this.#confirmation = { question: `Kill ${names}? The changes are saved, and the ticket waits for you. y: yes · other key: no`, action }
    else action()
  }

  #start({ agent, isActive, copy_of }: WorkerOverview): void {
    const squad = this.#squad.name
    if (isActive) this.#note = `${agent} runs already.`
    else if (squad === undefined) this.#note = `Start this worker in a terminal: asm run ${agent}`
    else if (copy_of !== undefined) this.#note = `${agent} was a temporary copy. To make a new one, select ${copy_of} and use the key c.`
    else this.#suspend(() => this.#cockpit.start(squad, agent, this.#person))
  }

  #copy({ agent, copy_of }: WorkerOverview): void {
    const squad = this.#squad.name
    if (squad === undefined) this.#note = 'Only an agent of a squad can have a copy.'
    else this.#suspend(() => this.#cockpit.copy(squad, copy_of ?? agent, this.#person))
  }

  #withRun({ agent, run }: WorkerOverview, action: (run: WorkerRun) => void): void {
    if (run) action(run)
    else this.#note = `${agent} did not run yet.`
  }

  #readText(prompt: string, action: (text: string) => void): void {
    const input = new Input({ prompt })
    input.focused = true
    input.onEscape = () => { this.#input = undefined }
    input.onSubmit = (text) => {
      this.#input = undefined
      action(text.trim())
    }
    this.#input = input
  }

  /** The screen continues while the action runs. `action` returns the text for the person. */
  #act(present: string, action: () => Promise<string>): void {
    this.#note = present
    void action().catch(messageOf).then((note) => {
      this.#note = note
      this.#refresh()
    })
  }

  /** Gives the terminal to a different program or to questions. */
  #suspend(action: () => Promise<void>): void {
    this.#isSuspended = true
    this.#tui.stop({ preserveScreen: true })
    // Ctrl+C is for the other program.
    const ignore = () => {}
    process.on('SIGINT', ignore)
    void action().then(() => '', messageOf).then((note) => {
      process.off('SIGINT', ignore)
      this.#note = note
      this.#isSuspended = false
      this.#tui.start()
      this.#refresh()
      this.#tui.requestRender(true)
    })
  }

  #showFile(file: string): void {
    const { error } = spawnSync('less', ['+G', file], { stdio: 'inherit' })
    if (error) throw new UserError(`The program "less" did not start. The log is ${file}`, { cause: error })
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
