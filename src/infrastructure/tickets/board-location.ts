import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { UserError } from '../../domain/user-error.ts'

const CONFIG_FILE = 'config.yml'

/** Finds the light-plan board: the path of a settings file, then LPM_BOARD_PATH, then the board of the main checkout. */
export class BoardLocation {
  readonly #mainProject: string
  /** The folder with the file config.yml of the board. Most often its name is ".lpm". */
  readonly #board: string | undefined

  /** A relative `path` starts from `mainProject`, so it names the same folder in each worktree. */
  constructor(mainProject: string, path?: string) {
    this.#mainProject = mainProject
    const shared = process.env.LPM_BOARD_PATH?.trim()
    if (path !== undefined) this.#board = this.#boardAt(resolve(mainProject, this.#expandHome(path)), 'The key "board"')
    else if (shared) this.#board = this.#boardAt(resolve(this.#expandHome(shared)), 'LPM_BOARD_PATH')
    else this.#board = this.#search(resolve(mainProject))
  }

  /** The project folder of the board. A board that is not in a folder ".lpm" gives its own folder. */
  get folder(): string {
    if (!this.#board) throw new UserError(`There is no light-plan board in ${this.#mainProject}. Create one: lpm init --template scrum --local`)
    return basename(this.#board) === '.lpm' ? dirname(this.#board) : this.#board
  }

  /** Names the board in LPM_BOARD_PATH for each program that this program starts. "lpm" and "lpm mcp" obey this variable. */
  share(): void {
    if (this.#board) process.env.LPM_BOARD_PATH = this.#board
  }

  /** The path is the project folder or the folder of the board. A search in the folders above could find a different board. */
  #boardAt(path: string, source: string): string {
    // A project folder can have its own config.yml, so ".lpm" comes first.
    const board = [join(path, '.lpm'), path].find((folder) => existsSync(join(folder, CONFIG_FILE)))
    if (!board) throw new UserError(`${source} names ${path}, but there is no light-plan board. Use the folder that contains .lpm.`)
    return board
  }

  #search(folder: string): string | undefined {
    const board = join(folder, '.lpm')
    if (existsSync(join(board, CONFIG_FILE))) return board
    return dirname(folder) === folder ? undefined : this.#search(dirname(folder))
  }

  #expandHome(path: string): string {
    return path.replace(/^~(?=\/|$)/, () => homedir())
  }
}
