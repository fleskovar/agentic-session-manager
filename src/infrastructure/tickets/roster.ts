import { BoardError, createResource, findBoardPaths, loadBoard, type BoardPaths, type LoadedBoard } from 'light-plan'
import type { TeamMember } from '../../domain/team.ts'
import { UserError } from '../../domain/user-error.ts'

/** The people and the agents of the light-plan board. */
export class Roster {
  readonly #paths: BoardPaths

  constructor(project: string) {
    const paths = findBoardPaths(project)
    if (!paths) throw new UserError(`There is no light-plan board in ${project}. Create one: lpm init --template scrum --local`)
    this.#paths = paths
  }

  members(): TeamMember[] {
    return this.#load().resources.map(({ id, title }) => ({ id, name: title }))
  }

  findOrAdd(name: string, discipline: string): TeamMember {
    const member = this.members().find((existing) => existing.name === name)
    if (member) return member
    try {
      const { id } = createResource(this.#load(), { type: 'person', title: name, attributes: { discipline } })
      console.error(`Added  ${name} (${id}) to the board`)
      return { id, name }
    } catch (error) {
      if (error instanceof BoardError) throw new UserError([error.message, ...error.details].join('\n'), { cause: error })
      throw error
    }
  }

  #load(): LoadedBoard {
    return loadBoard(this.#paths)
  }
}
