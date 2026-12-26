import {
  BoardError, createResource, findBoardPaths, isGenericResource, linkResource, loadBoard, namedResources,
  type BoardPaths, type LoadedBoard, type Resource,
} from 'light-plan'
import type { ResourceKind, TeamMember } from '../../domain/team.ts'
import { UserError } from '../../domain/user-error.ts'

/** The people, the agents and the roles of the light-plan board. */
export class Roster {
  readonly #paths: BoardPaths

  constructor(project: string) {
    const paths = findBoardPaths(project)
    if (!paths) throw new UserError(`There is no light-plan board in ${project}. Create one: lpm init --template scrum --local`)
    this.#paths = paths
  }

  members(): TeamMember[] {
    return namedResources(this.#load()).map(({ id, title }) => ({ id, name: title }))
  }

  /** Accepts a name or an id. */
  kindOf(name: string): ResourceKind | undefined {
    const board = this.#load()
    const resource = this.#find(board, name)
    return resource ? (isGenericResource(board, resource) ? 'role' : 'person') : undefined
  }

  idOf(name: string): string {
    const resource = this.#find(this.#load(), name)
    if (!resource) throw new UserError(`The board has no person or agent "${name}".`)
    return resource.id
  }

  findOrAdd(name: string, discipline?: string): TeamMember {
    const { id, title } = this.#findOrCreate('person', name, { discipline })
    return { id, name: title }
  }

  /** Adds the agent and its role, if the board does not have them, and connects them. */
  join(name: string, role?: string, description?: string): TeamMember {
    const member = this.findOrAdd(name, description)
    if (role === undefined) return member
    const { id } = this.#findOrCreate('role', role)
    const board = this.#load()
    const person = this.#find(board, member.id)
    if (person && !person.covers.includes(id)) this.#change(() => linkResource(board, person, { covers: [id] }))
    return member
  }

  /** `findResource` of lpm also accepts the start of a name, so it could select a different person. */
  #find({ resources }: LoadedBoard, name: string): Resource | undefined {
    return resources.find(({ id, title }) => id === name || title.toLowerCase() === name.toLowerCase())
  }

  #findOrCreate(type: ResourceKind, title: string, attributes = {}): Resource {
    const existing = this.#find(this.#load(), title)
    if (existing) return existing
    const created = this.#change(() => createResource(this.#load(), { type, title, attributes }))
    console.error(`Added  ${title} (${created.id}) to the board`)
    return created
  }

  #change<Result>(change: () => Result): Result {
    try {
      return change()
    } catch (error) {
      if (error instanceof BoardError) throw new UserError([error.message, ...error.details].join('\n'), { cause: error })
      throw error
    }
  }

  #load(): LoadedBoard {
    return loadBoard(this.#paths)
  }
}
