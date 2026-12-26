import { BOARD_ENV_VAR, BoardError, boardPathsFromEnv, expandHome, findBoardPaths, type BoardPaths } from 'light-plan'
import { existsSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { UserError } from '../../domain/user-error.ts'

/** Finds the light-plan board: the path of a settings file, then LPM_BOARD_PATH, then the board of the main checkout. */
export class BoardLocation {
  readonly #mainProject: string
  readonly #paths: BoardPaths | null

  /** A relative `path` starts from `mainProject`, so it names the same folder in each worktree. */
  constructor(mainProject: string, path?: string) {
    this.#mainProject = mainProject
    try {
      this.#paths = path === undefined ? boardPathsFromEnv() ?? findBoardPaths(mainProject) : this.#boardAt(resolve(mainProject, expandHome(path)))
    } catch (error) {
      if (error instanceof BoardError) throw new UserError([error.message, ...error.details].join('\n'), { cause: error })
      throw error
    }
  }

  /** The project folder of the board. */
  get folder(): string {
    if (!this.#paths) throw new UserError(`There is no light-plan board in ${this.#mainProject}. Create one: lpm init --template scrum --local`)
    return this.#paths.root
  }

  /** Names the board in LPM_BOARD_PATH for each program that this program starts. "lpm" and "lpm mcp" obey this variable. */
  share(): void {
    if (this.#paths) process.env[BOARD_ENV_VAR] = this.#paths.lpmDir
  }

  #boardAt(path: string): BoardPaths | null {
    const folder = basename(path) === '.lpm' ? dirname(path) : path
    // Without this check, lpm also searches the folders above and could find a different board.
    if (!existsSync(join(folder, '.lpm/config.yml'))) throw new UserError(`The key "board" names ${path}, but there is no light-plan board. Use the folder that contains .lpm.`)
    return findBoardPaths(folder)
  }
}
