import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Interviewer, Person } from '../domain/interviewer.ts'
import { UserError } from '../domain/user-error.ts'
import { Templates } from '../infrastructure/templates.ts'
import { TEST_COMMAND_QUESTION, TestCommandFinder } from '../infrastructure/test-command-finder.ts'
import { Lpm } from '../infrastructure/tickets/lpm-program.ts'
import { TEST_COMMAND, TESTS } from './project-setup.ts'

/** The guardrail that needs the files that only a person can approve, and these files in the ready-made guardrail. */
const APPROVAL_PATHS = 'approval-paths'
const DEFAULT_APPROVAL_PATHS = ['.asm', '.claude']

/** `lpm` prints this for each new document. */
const CREATED = /^Created (\S+)/m

/** Fires one time while the ticket is in progress: a prompt for the agent, or a command. */
interface TicketAction {
  name: string
  kind: 'prompt' | 'run'
  text: string
}

interface TicketTemplate {
  type: string
  title: string
  action?: TicketAction
}

/** The standard tickets of a feature. Each ticket waits for the one before it, because all of them use one branch. */
interface FeatureTemplate {
  title: string
  description: string
  tickets: TicketTemplate[]
}

const REQUIREMENTS: TicketTemplate = { type: 'review', title: 'Approve the requirements of {{title}}' }
const DESIGN: TicketTemplate[] = [
  { type: 'design', title: 'Design {{title}}', action: { name: 'reasons', kind: 'prompt', text: 'Name in the ticket the constraints of the design and each option that you refused, with the reason.' } },
  { type: 'review', title: 'Approve the design of {{title}}' },
  { type: 'scaffold', title: 'Build the classes of {{title}} without logic' },
]
const EXPLAIN_TESTS: TicketAction = {
  name: 'explain-tests',
  kind: 'prompt',
  text: 'For each new test, run "pmt test new" and explain the test in its document. Read the test again and compare it with the text. Then run "pmt test accept".',
}
const DEVELOPMENT: TicketTemplate[] = [
  { type: 'test', title: 'Write the failing tests of {{title}}', action: EXPLAIN_TESTS },
  { type: 'implementation', title: 'Implement {{title}}', action: { name: 'link-code', kind: 'prompt', text: 'Link the new code to its feature with "pmt link". "pmt unlinked" lists the source files without a feature.' } },
]
const DOCUMENTATION: TicketTemplate = {
  type: 'documentation',
  title: 'Document and release {{title}}',
  // The snapshot ends the locked plan. The guardrail "ticket-actions" sets the variables.
  action: { name: 'snapshot', kind: 'run', text: 'cd "${ASM_WORKSPACE:?}" && cdec snapshot take "$ASM_TICKET"' },
}

const FEATURE_TEMPLATES: FeatureTemplate[] = [
  { title: 'Feature', description: 'A feature that changes classes or dependencies: requirements, design, tests, implementation, documents', tickets: [REQUIREMENTS, ...DESIGN, ...DEVELOPMENT, DOCUMENTATION] },
  { title: 'Feature without a design', description: 'A feature that changes no class and no dependency', tickets: [REQUIREMENTS, ...DEVELOPMENT, DOCUMENTATION] },
  { title: 'Bug', description: 'A defect in a released feature. Put it in the epic "Maintenance"', tickets: [{ type: 'bug', title: 'Correct {{title}}', action: EXPLAIN_TESTS }, DOCUMENTATION] },
]

/** Creates the light-plan board of a project from the board template for squads. */
export class BoardSetup {
  readonly #project: string
  readonly #interviewer: Interviewer
  readonly #person: Person
  readonly #templates = new Templates()
  readonly #testCommands = new TestCommandFinder()

  constructor(project: string, interviewer: Interviewer, person: Person) {
    this.#project = project
    this.#interviewer = interviewer
    this.#person = person
  }

  /** Asks for the values of the project, creates the board and adds its registry templates. It stops when the project has a board. */
  async create(): Promise<void> {
    if (existsSync(join(this.#project, '.lpm'))) throw new UserError(`${this.#project} has a light-plan board. This command changes no board.`)
    // Without the program, this stops the command before the first question.
    new Lpm().run(['--version'])

    const testCommand = await this.#interviewer.ask(TEST_COMMAND_QUESTION, this.#testCommands.find(this.#project))
    const board = this.#templates.boardTemplate({
      [TEST_COMMAND]: testCommand,
      SOURCE_FILES: await this.#askFolders('Folders with the source code', ['src', 'lib', 'app']),
      TEST_FILES: await this.#askFolders('Folders with the tests', ['tests', 'test']),
      DEMO_FILES: await this.#askFolders('Folders with the demos', ['demos', 'examples']),
    })
    const approvalPaths = this.#list(await this.#interviewer.ask('Files and folders that only a person can approve', DEFAULT_APPROVAL_PATHS.join(' ')))
    await this.#approveCommands()

    this.#createBoard(board)
    this.#templates.copyGuardrail(TESTS, this.#project, { [TEST_COMMAND]: JSON.stringify(testCommand) })
    this.#templates.copyGuardrail(APPROVAL_PATHS, this.#project, { [this.#shellWords(DEFAULT_APPROVAL_PATHS)]: this.#shellWords(approvalPaths) })
  }

  /** The suggestion is the first folder that the project has. Returns a YAML list of patterns. */
  async #askFolders(question: string, candidates: [string, ...string[]]): Promise<string> {
    const suggestion = candidates.find((folder) => existsSync(join(this.#project, folder))) ?? candidates[0]
    const folders = this.#list(await this.#interviewer.ask(question, suggestion))
    return JSON.stringify(folders.map((folder) => `${folder}/**`))
  }

  /** `lpm` runs the command of an action only after a person approved its text. `lpm actions add` records the approval. */
  async #approveCommands(): Promise<void> {
    const commands = FEATURE_TEMPLATES.flatMap(({ tickets }) => tickets).flatMap(({ action }) => (action?.kind === 'run' ? [action.text] : []))
    const list = [...new Set(commands)].map((command) => `  ${command}`).join('\n')
    if (!await this.#person.confirm(`The tickets of this board run these commands with no question:\n${list}\nDo you approve them?`)) throw new UserError('The project did not change, because you did not approve the commands.')
  }

  #createBoard(config: string): void {
    const folder = mkdtempSync(join(tmpdir(), 'asm-board-'))
    try {
      const file = join(folder, 'squad.yml')
      writeFileSync(file, config)
      new Lpm().run(['init', this.#project, '--template', file, '--local'])
    } finally {
      rmSync(folder, { recursive: true })
    }
    const lpm = new Lpm(this.#project)
    // In the registry, a folder takes the place of the epic.
    const parent = this.#add(lpm, ['folder', '--title', 'Features'])
    for (const feature of FEATURE_TEMPLATES) this.#addFeature(lpm, parent, feature)
  }

  #addFeature(lpm: Lpm, parent: string, { title, description, tickets }: FeatureTemplate): void {
    const parameters = ['--param', 'title:string:required', '--param', 'document:string', '--set', 'document={{document}}']
    const feature = this.#add(lpm, ['feature', '--title', '{{title}}', '--parent', parent, '--description', `${title}. ${description}`, ...parameters])
    let previous: string | undefined
    for (const { type, title: ticketTitle, action } of tickets) {
      const ticket = this.#add(lpm, [type, '--title', ticketTitle, '--parent', feature])
      if (previous) lpm.run(['link', ticket, '--depends-on', previous])
      if (action) lpm.run(['actions', 'add', ticket, action.name, '--status', 'in_progress', `--${action.kind}`, action.text])
      previous = ticket
    }
  }

  /** Returns the id of the new registry template. */
  #add(lpm: Lpm, args: string[]): string {
    const output = lpm.run(['template', 'new', ...args])
    const [, id] = CREATED.exec(output) ?? []
    if (!id) throw new Error(`"lpm template new" printed no id:\n${output}`)
    return id
  }

  /** The person separates the paths with spaces or commas. */
  #list(answer: string): string[] {
    return answer.split(/[\s,]+/).filter(Boolean).map((path) => path.replace(/^\.\//, '').replace(/\/+$/, ''))
  }

  #shellWords(paths: string[]): string {
    return paths.map((path) => `'${path.replaceAll("'", `'\\''`)}'`).join(' ')
  }
}
