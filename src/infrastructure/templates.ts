import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { SessionType } from '../domain/session.ts'
import { GuardrailCatalog } from './guardrails/guardrail-catalog.ts'
import { listSessionTypes, loadSessionType } from './settings.ts'
import { SQUAD_FILE_END, SQUADS } from './tickets/squad-file.ts'
import { WORKERS } from './tickets/worker-file.ts'

/** This folder has the layout of a project, so the functions for the settings of a project can read it. */
const TEMPLATES = join(import.meta.dirname, '../../templates')

/** The ready-made files of the tool. A copy never replaces a file of the project. */
export class Templates {
  sessionTypes(): SessionType[] {
    return listSessionTypes(TEMPLATES)
  }

  /** Copies the session type and its guardrails. */
  copySessionType(name: string, project: string): void {
    const used = loadSessionType(TEMPLATES, name).guardrails.map((reference) => GuardrailCatalog.toUse(reference).use)
    // A built-in check has no folder.
    for (const guardrail of new GuardrailCatalog(TEMPLATES).names().filter((folder) => used.includes(folder))) this.copyGuardrail(guardrail, project)
    const file = join('.asm/session_types', `${name}.session.yml`)
    this.#write(file, project, readFileSync(join(TEMPLATES, file), 'utf8'))
  }

  /** The config of a board for a squad. Each key of `values` is a placeholder in the template. */
  boardTemplate(values: Record<string, string>): string {
    return this.#fill(readFileSync(join(TEMPLATES, 'board/squad.yml'), 'utf8'), values)
  }

  /** Copies one guardrail. Each key of `values` is a text in the file that its value replaces. */
  copyGuardrail(name: string, project: string, values: Record<string, string> = {}): void {
    const file = join('.asm/guardrails', name, 'guardrail.yml')
    this.#write(file, project, this.#fill(readFileSync(join(TEMPLATES, file), 'utf8'), values))
  }

  /** Creates a squad file. `content` is the YAML text of the squad. The template explains the keys. */
  copySquad(name: string, project: string, content: string): void {
    const template = readFileSync(join(TEMPLATES, SQUADS, 'squad.yml'), 'utf8')
    this.#write(join(SQUADS, `${name}${SQUAD_FILE_END}`), project, `${template.replace('SQUAD', () => name)}\n${content}`)
  }

  /** Creates a worker file. Each value is YAML text for a key. An empty value removes the key. */
  copyWorker(name: string, project: string, values: Record<string, string>): void {
    const template = readFileSync(join(TEMPLATES, WORKERS, 'worker.yml'), 'utf8')
    const text = Object.entries(values).reduce((content, [key, value]) => this.#setKey(content, key, value), template)
    this.#write(join(WORKERS, `${name}.yml`), project, text)
  }

  /** The keys of the template have one line each. A new value keeps the comment of its line. */
  #setKey(content: string, key: string, value: string): string {
    const line = new RegExp(`^${key}: .*?( +#.*)?\\n`, 'm')
    return content.replace(line, (_, comment = '') => (value ? `${key}: ${value}${comment}\n` : ''))
  }

  /** The function prevents a special meaning of "$" in a value. */
  #fill(text: string, values: Record<string, string>): string {
    return Object.entries(values).reduce((content, [name, value]) => content.replaceAll(name, () => value), text)
  }

  #write(file: string, project: string, text: string): void {
    const target = join(project, file)
    if (existsSync(target)) {
      console.error(`Kept   ${file}`)
      return
    }
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, text)
    console.error(`Added  ${file}`)
  }
}
