import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { SessionType } from '../domain/session.ts'
import { listSessionTypes, loadSessionType } from './settings.ts'

/** This folder has the layout of a project, so the functions for the settings of a project can read it. */
const TEMPLATES = join(import.meta.dirname, '../../templates')

/** The ready-made files of the tool. A copy never replaces a file of the project. */
export class Templates {
  sessionTypes(): SessionType[] {
    return listSessionTypes(TEMPLATES)
  }

  /** Copies the session type and its guardrails. */
  copySessionType(name: string, project: string): void {
    for (const guardrail of loadSessionType(TEMPLATES, name).guardrails) this.#copy(`guardrails/${guardrail}/guardrail.yml`, project)
    this.#copy(`session_types/${name}/session.yml`, project)
  }

  #copy(path: string, project: string): void {
    const file = join('.agent_sessions', path)
    const target = join(project, file)
    if (existsSync(target)) {
      console.error(`Kept   ${file}`)
      return
    }
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, readFileSync(join(TEMPLATES, file), 'utf8'))
    console.error(`Added  ${file}`)
  }
}
