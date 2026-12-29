import { z } from 'zod'
import type { ResourceKind, TeamMember } from '../../domain/team.ts'
import { UserError } from '../../domain/user-error.ts'
import { Lpm } from './lpm-program.ts'

const resourceList = z.object({ documents: z.array(z.object({ id: z.string(), title: z.string(), generic: z.boolean() })) })
const resourceDocument = z.object({ covers: z.array(z.string()) })
const createdDocument = z.object({ created: z.string() })

/** A person, an agent or a role of the board. */
interface LpmResource {
  id: string
  title: string
  /** True for a role. */
  generic: boolean
}

/** The people, the agents and the roles of the light-plan board. */
export class Roster {
  readonly #lpm: Lpm
  /** The answer of `lpm`, until this object changes the board. A squad file asks for many names. */
  #known: LpmResource[] | undefined

  /** `boardFolder` is the folder that contains ".lpm". */
  constructor(boardFolder: string) {
    this.#lpm = new Lpm(boardFolder)
  }

  members(): TeamMember[] {
    return this.#resources().filter(({ generic }) => !generic).map(({ id, title }) => ({ id, name: title }))
  }

  /** Accepts a name or an id. */
  kindOf(name: string): ResourceKind | undefined {
    const resource = this.#find(name)
    return resource && (resource.generic ? 'role' : 'person')
  }

  idOf(name: string): string {
    const resource = this.#find(name)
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
    const { covers } = resourceDocument.parse(this.#lpm.call('get_document', { id: member.id }))
    if (!covers.includes(id)) this.#lpm.run(['link', member.id, '--covers', id])
    return member
  }

  /** `lpm` also accepts the start of a name, so it could select a different person. */
  #find(name: string): LpmResource | undefined {
    return this.#resources().find(({ id, title }) => id === name || title.toLowerCase() === name.toLowerCase())
  }

  #findOrCreate(type: ResourceKind, title: string, attributes = {}): LpmResource {
    const existing = this.#find(title)
    if (existing) return existing
    const { created: id } = createdDocument.parse(this.#lpm.call('create_document', { type, title, attributes }))
    this.#known = undefined
    console.error(`Added  ${title} (${id}) to the board`)
    return { id, title, generic: type === 'role' }
  }

  #resources(): LpmResource[] {
    // ponytail: 500 is the highest limit of this tool. Read the list in parts when a team has more people and roles.
    this.#known ??= resourceList.parse(this.#lpm.call('list_documents', { kind: 'resource', limit: 500 })).documents
    return this.#known
  }
}
