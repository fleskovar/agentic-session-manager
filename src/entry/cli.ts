#!/usr/bin/env node
import { existsSync } from 'node:fs'
import { basename, join, relative } from 'node:path'
import { parseArgs } from 'node:util'
import { AgentPackage } from '../application/agent-package.ts'
import { Cockpit } from '../application/cockpit.ts'
import { GuardrailPackages } from '../application/guardrail-packages.ts'
import { ModelAccess } from '../application/model-access.ts'
import { HUMAN_SUPERVISOR, ProjectSetup } from '../application/project-setup.ts'
import { runSession } from '../application/session.ts'
import { SkillPackage } from '../application/skill-package.ts'
import { SquadRunner } from '../application/squad-runner.ts'
import { Worker } from '../application/worker.ts'
import { WorkerControl } from '../application/worker-control.ts'
import { createWorktree, findSettings, findWorktree, mainProjectFolder, workspaceFolder } from '../application/worktree.ts'
import type { Interviewer, Person } from '../domain/interviewer.ts'
import type { SessionResult, SessionType } from '../domain/session.ts'
import { SessionModels } from '../domain/session-models.ts'
import { SessionReference } from '../domain/session-reference.ts'
import type { SquadMember } from '../domain/squad.ts'
import type { TeamMember } from '../domain/team.ts'
import { UserError } from '../domain/user-error.ts'
import type { WorkerConfig } from '../domain/worker.ts'
import { ConversationIndex } from '../infrastructure/conversation-index.ts'
import { GuardrailCatalog } from '../infrastructure/guardrails/guardrail-catalog.ts'
import { ModelAccount } from '../infrastructure/opencode/model-account.ts'
import { OpenCode } from '../infrastructure/opencode/open-code.ts'
import { readRecords, recordsFile, statisticsTable } from '../infrastructure/records.ts'
import { RunFolder } from '../infrastructure/run-folder.ts'
import { applyOverrides, findProject, listSessionTypes, loadProjectConfig, loadSessionType, lookForProject, parseControl } from '../infrastructure/settings.ts'
import { Templates } from '../infrastructure/templates.ts'
import { TEST_COMMAND_QUESTION } from '../infrastructure/test-command-finder.ts'
import { BoardLocation } from '../infrastructure/tickets/board-location.ts'
import { runLpmProvider } from '../infrastructure/tickets/lpm.ts'
import { Roster } from '../infrastructure/tickets/roster.ts'
import { SquadFile } from '../infrastructure/tickets/squad-file.ts'
import { loadWorker, WORKERS } from '../infrastructure/tickets/worker-file.ts'
import { ClaudeCommands } from './claude-commands.ts'
import { CockpitScreen } from './cockpit-screen.ts'
import { LpmCommands } from './lpm-commands.ts'
import { Table } from './table.ts'
import { Terminal } from './terminal.ts'
import { WorkerInterview } from './worker-interview.ts'

const USAGE = `Usage
  asm session list                      Print the session types of the project
  asm session guardrails <name>         Print the guardrails of a session type for each hook, in the order in which they run
  asm session templates                 Print the ready-made session types
  asm session add [name...]             Copy ready-made session types and their guardrails into the project, to change them.
                                        Without a name, select one from a list
  asm session new [name] [options]      Start OpenCode with a session type of the project. Without a name, select it from
                                        a list. The tool first adds a ready-made type that the project does not have.
                                        Add flavors to the name with "+", for example developer+csharp+game-dev
  asm claude session new [name]         Use a session type in Claude Code: install its skills, sub-agents, instructions, MCP
                                        servers and guardrails for this checkout. It replaces the active one. Then start a
                                        new conversation
  asm claude session end                Remove all that the active session type installed for Claude Code
  asm claude session status             Print the active session type of this checkout
  asm login <provider>                  Connect or replace the account of a model provider, for example anthropic. The
                                        other commands start this login themselves when an account is missing
  asm worker new <name>                 Create a worker file to fill in. With --interactive, answer questions instead
  asm squad new <name> [types...]       Create a squad file, its session types and its members on the board: the developers
                                        that you name, a senior developer and a supervisor.
                                        For example: asm squad new shop developer+python developer+typescript
  asm squad up <name> [agents...]       Add the agents of a squad file to the board and start them in the background, each in
                                        its own worktree. Without agent names, start all of them. Then open the cockpit.
                                        Without a terminal, print the lines of the agents and wait. Ctrl+C stops them
  asm squad down <name>                 Stop the agents of a squad. Each agent saves its changes and returns its ticket
  asm cockpit [squad]                   See what each worker does, its tickets and its cost. Send a message to an agent, and
                                        stop, start or copy a worker. The workers continue after you close the cockpit
  asm lpm init                          Create a light-plan board for a squad: its types of ticket, conditions and templates.
                                        Asks for the test command, the folders and the protected files
  asm lpm review <ticket>               Open the feature of a ticket in the worktree "review", and start the viewer of cdec
  asm worktree new <name>               Create a git worktree that is ready for an agent, and print its path
  asm stats                             Print the sessions, the cost and the tokens for each session type and model
  asm guardrails install                Install the packages of the guardrails that the project does not have. The start of
                                        an agent also asks for them
  asm guardrails prune                  Delete the packages that the tool installed and that no guardrail needs
  asm apm install                       Install the skills of asm in this project, for its agents. Run it again after each
                                        upgrade of asm. The program apm must be in PATH
  asm apm uninstall                     Remove the skills of asm from this project
  asm run <worker>                      Do the tickets of a worker file with no person present. For one agent of a squad:
                                        asm run <squad>/<agent>
  asm provider lpm <operation>          Get or close a ticket on a light-plan board. A worker uses this command

Options
  -p, --prompt <text>            Do one task with no person present, then exit
  -w, --worker <worker>          Do tickets with this worker file and this session type
  --worktree <name>              Work in this git worktree. The tool creates it if it does not exist
  --no-link                      Do not link or copy files into a new worktree
  -of, --overrides-file <path>   Replace settings of the session type for this session
  --guardrails-disable <names>   Do not run these guardrails in this session
  --guardrails-enable <names>    Also run these guardrails in this session
  --autonomy <ask|auto>          "ask": the agent asks when a requirement is not clear. "auto": it decides, and reports
                                 each assumption. The option has priority over the keys in the files
  --permission-mode <mode>       Which tool calls need an approval: manual, accept_edits, plan, auto or allow_all. The option has
                                 priority over the keys in the files. In an open session, use the command /mode <mode>
  --as <name>                    Run a temporary copy of an agent with this name: asm run <squad>/<agent> --as <name>
  --keep                         Keep the session folder and print its path
  --person <id>                  The person on the board who decides for the squad. The default is "Human Supervisor"
  --board <path>                 The light-plan board of a new squad, for its squad file. A relative path starts from the
                                 project folder. The default is LPM_BOARD_PATH, or the board of the project
  --target <names>               The harnesses that get the skills of asm, for example claude,opencode. The default is the
                                 targets in apm.yml, or the harnesses that apm finds in the project
  -i, --interactive              Ask questions, and write the answers in the new worker file
  --test-command <command>       The command for the guardrail "tests" of a ready-made session type, and for a new board
  -y, --yes                      Do not ask questions: agree, and use the test command that the tool finds
                                 The start of an agent does not install a missing package. It stops and names the command
  -h, --help                     Print this text`

async function main(argv: string[]): Promise<number> {
  const { values, positionals } = parseArguments(argv)
  const [group, command, name] = positionals
  if (values.help || !group) {
    console.log(USAGE)
    return 0
  }
  if (values.board !== undefined && !(group === 'squad' && command === 'new')) throw new UserError('Use --board only with "asm squad new". For other commands, write the key "board" in the file, or set LPM_BOARD_PATH.')
  const startsAgent = group === 'run' || (group === 'session' && command === 'new')
  if (values.autonomy !== undefined && !startsAgent) throw new UserError('Use --autonomy only with "asm session new" and "asm run". For a squad, write the key "autonomy" in the squad file.')
  if (values['permission-mode'] !== undefined && !startsAgent) throw new UserError('Use --permission-mode only with "asm session new" and "asm run". For a squad, write the key "permission_mode" in the squad file.')
  const isInteractive = Boolean(process.stdin.isTTY) && !values.yes
  const terminal = new Terminal(process.stdin, process.stderr, isInteractive)
  const testCommand = values['test-command']
  const interviewer: Interviewer = testCommand ? { ask: async (question, suggestion) => (question === TEST_COMMAND_QUESTION ? testCommand : terminal.ask(question, suggestion)) } : terminal
  /** With --yes, the person agrees to each question. */
  const person: Person = values.yes ? { isPresent: true, confirm: async () => true } : terminal
  if (group === 'session' && command === 'list') {
    const project = findProject(process.cwd())
    printSessionTypes(project)
    const present = listSessionTypes(project).map((type) => type.name)
    const others = new Templates().sessionTypes().map((type) => type.name).filter((type) => !present.includes(type))
    if (others.length > 0) console.error(`\nReady-made types that this project does not have: ${others.join(', ')}.\nTo copy one: asm session add <name>`)
    return 0
  }
  if (group === 'session' && command === 'guardrails' && name) {
    const project = findProject(process.cwd())
    Table.ofGuardrails(new GuardrailCatalog(project).load(loadSessionType(project, name).guardrails)).print()
    return 0
  }
  if (group === 'session' && command === 'templates') {
    new Table(new Templates().sessionTypes().map((type) => [type.name, type.model, type.description, flavorsText(type)])).print()
    return 0
  }
  if (group === 'session' && command === 'add') {
    const setup = new ProjectSetup(process.cwd(), interviewer)
    const present = listSessionTypes(setup.project)
    const selected = name ? positionals.slice(2) : [await terminal.choose('Session type to copy', new Templates().sessionTypes().map((type) => type.name))]
    for (const sessionType of selected) {
      await setup.addSessionType(sessionType)
      const kept = present.find((type) => type.name === new SessionReference(sessionType).type)
      if (kept) console.error(`Kept   ${relative(setup.project, kept.folder)}/${kept.name}.session.yml`)
    }
    console.error(`\nChange the files if necessary. Then start a session:\n${selected.map((sessionType) => `  asm session new ${sessionType}`).join('\n')}`)
    return 0
  }
  if (group === 'worker' && command === 'new' && name) {
    const setup = new ProjectSetup(process.cwd(), interviewer)
    const file = join(setup.project, WORKERS, `${name}.yml`)
    if (basename(name) !== name) throw new UserError(`"${name}" is not a valid name for a worker.`)
    if (existsSync(file)) throw new UserError(`${file} exists. Change that file, or use a different name.`)
    if (!values.interactive) {
      setup.addWorker(name)
      return 0
    }
    const members = new Roster(new BoardLocation(mainProjectFolder(setup.project)).folder).members()
    const answers = await new WorkerInterview(terminal, members, selectableNames(setup.project)).run()
    await setup.addSessionType(answers.session_type)
    setup.addWorker(name, answers)
    return 0
  }
  if (group === 'squad' && command === 'new') {
    // The name comes first, so "asm squad new developer+python" must not make a squad with that name.
    if (!name || !/^\w[\w-]*$/.test(name)) throw new UserError('Give the squad a name with letters, digits, "-" and "_": asm squad new <name> [session types of the developers...]')
    const setup = new ProjectSetup(process.cwd(), interviewer)
    const members = new Roster(new BoardLocation(mainProjectFolder(setup.project), values.board).folder).members()
    const developers = positionals.length > 3 ? positionals.slice(3) : [await terminal.choose('Session type of the developer', selectableNames(setup.project).filter((type) => /^(?!senior-)(.*-)?developer(\+|$)/.test(type)))]
    const label = ({ id, name: memberName }: TeamMember) => `${id}  ${memberName}`
    const mustChoose = isInteractive && members.length > 0 && !members.some((member) => member.name === HUMAN_SUPERVISOR)
    const person = values.person ?? (mustChoose ? await terminal.choose('Person who decides', [`Add "${HUMAN_SUPERVISOR}" to the board`, ...members.map(label)]) : undefined)
    const personId = members.find((member) => label(member) === person)?.id ?? values.person
    await setup.addSquad(name, developers, { person: personId, board: values.board })
    console.log(`\nLook at .asm/squads/${name}.squad.yml. Then commit .asm to the branch main.\nTo start the squad: asm squad up ${name}`)
    return 0
  }
  if (group === 'squad' && command === 'up' && name) {
    const project = findSettings(process.cwd())
    const file = new SquadFile(project, name, mainProjectFolder(project))
    const runner = new SquadRunner(file)
    const runs = await runner.start(positionals.length > 3 ? positionals.slice(3) : Object.keys(file.squad.agents), terminal)
    return isInteractive && process.stdout.isTTY ? openCockpit(project, terminal, name) : runner.wait(runs)
  }
  if (group === 'squad' && command === 'down' && name) {
    const project = findSettings(process.cwd())
    const runner = new SquadRunner(new SquadFile(project, name, mainProjectFolder(project)))
    const runs = runner.active()
    if (runs.length === 0) console.log(`No agent of the squad "${name}" runs.`)
    const agentNames = (folders: RunFolder[]) => folders.map((run) => run.read().agent).join(', ')
    if (runs.length > 0) console.error(`Each agent saves its changes and returns its ticket: ${agentNames(runs)}`)
    const late = await runner.stop(runs)
    if (runs.length > late.length) console.log('The changes are saved, and the tickets are in the queue again.')
    if (late.length > 0) throw new UserError(`These agents did not stop: ${agentNames(late)}. Look at them with "asm cockpit ${name}", and use the key "k" to kill them.`)
    return 0
  }
  if (group === 'cockpit') {
    if (!process.stdin.isTTY || !process.stdout.isTTY) throw new UserError('The cockpit needs a terminal.')
    return openCockpit(findSettings(process.cwd()), terminal, command)
  }
  if (group === 'lpm' && command === 'init') {
    await new LpmCommands(person, interviewer).init()
    return 0
  }
  if (group === 'lpm' && command === 'review' && name) {
    await new LpmCommands(person, interviewer).review(name)
    return 0
  }
  if (group === 'provider' && command === 'lpm' && name) {
    await runLpmProvider(name, new BoardLocation(process.cwd()).folder)
    return 0
  }
  if (group === 'guardrails' && (command === 'install' || command === 'prune')) {
    const project = findProject(process.cwd())
    const packages = new GuardrailPackages(new GuardrailCatalog(project).loadAll(), loadProjectConfig(project), project, person)
    await (command === 'install' ? packages.install() : packages.prune())
    return 0
  }
  if (group === 'apm' && command === 'install') {
    const path = new SkillPackage(process.cwd()).install(values.target.flatMap((names) => names.match(/[^\s,]+/g) ?? []))
    console.log(`apm.yml reads the skills of asm from ${path}\nAfter each upgrade of asm, run "asm apm install" in this project.`)
    return 0
  }
  if (group === 'apm' && command === 'uninstall') {
    new SkillPackage(process.cwd()).uninstall()
    console.log('Removed the skills of asm from this project.')
    return 0
  }
  if (group === 'worktree' && command === 'new' && name) {
    const project = findSettings(process.cwd())
    console.log(createWorktree({ project, name, settings: loadProjectConfig(project).worktree, link: !values['no-link'] }))
    return 0
  }
  if (group === 'stats') {
    const records = readRecords()
    if (records.length === 0) console.log(`No session has a record in ${recordsFile()}.`)
    else new Table(statisticsTable(records)).print()
    return 0
  }
  if (group === 'login' && command) {
    if (!terminal.isPresent) throw new UserError('A login needs a terminal.')
    await OpenCode.prepareDatabase()
    await ModelAccount.for(command, new OpenCode(process.env)).connect()
    return 0
  }
  if (group === 'claude' && command === 'session' && (name === 'new' || name === 'end' || name === 'status')) {
    if (values.worktree !== undefined || values['overrides-file'] !== undefined) throw new UserError('--worktree and --overrides-file have no effect in Claude Code. Run the command in the folder of the worktree, and change the file of the session type.')
    const claude = new ClaudeCommands(terminal, interviewer)
    const guardrails = { enable: values['guardrails-enable'], disable: values['guardrails-disable'] }
    if (name === 'new') await claude.start(positionals[3] ?? await terminal.choose('Session type', selectableNames(new ProjectSetup(process.cwd(), interviewer).project)), guardrails)
    else await claude[name]()
    return 0
  }
  if (group === 'run' && command) return startWorker({ name: command, values, person: terminal })
  if (group === 'session' && command === 'new') {
    if (values.worker) return startWorker({ name: values.worker, values, person: terminal, sessionType: name })
    const control = parseControl({ autonomy: values.autonomy, permission_mode: values['permission-mode'] })
    if (values.prompt !== undefined && control.autonomy === 'ask') throw new UserError('--autonomy ask is not possible with --prompt, because nobody can answer the agent. Start the session without --prompt, or use --autonomy auto.')
    const setup = new ProjectSetup(process.cwd(), interviewer)
    const sessionType = name ?? await terminal.choose('Session type', selectableNames(setup.project))
    await setup.addSessionType(sessionType)
    const { project, workspace } = findFolders(values)
    const changedType = loadChangedType(project, sessionType, values)
    const references = GuardrailCatalog.select(changedType.guardrails, { enable: values['guardrails-enable'], disable: values['guardrails-disable'] })
    new BoardLocation(mainProjectFolder(project), changedType.board).share()
    await AgentPackage.prepare([changedType], terminal)
    const access = new ModelAccess([changedType], terminal)
    await access.prepare()
    access.share()
    const guardrails = new GuardrailCatalog(project).load(references)
    const config = loadProjectConfig(project)
    await new GuardrailPackages(guardrails, config, workspace, terminal).prepare()
    const result = await runSession({
      project: workspace,
      sessionType: { ...changedType, autonomy: control.autonomy ?? changedType.autonomy, permission_mode: control.permission_mode ?? changedType.permission_mode },
      guardrails,
      tools: config.tools,
      index: conversationIndex(project),
      prompt: values.prompt,
      keepFolder: values.keep,
    })
    return reportResult(result)
  }
  throw new UserError(`Unknown command: ${positionals.join(' ')}\n\n${USAGE}`)
}

async function openCockpit(project: string, person: Person, squad?: string): Promise<number> {
  await new CockpitScreen(new Cockpit(mainProjectFolder(project), project), person).open(squad)
  return 0
}

type Values = ReturnType<typeof parseArguments>['values']

/** What the command line says about the worker to start. */
interface WorkerStart {
  /** A worker file, or <squad>/<agent>. */
  name: string
  values: Values
  person: Person
  /** Replaces the session type of the worker. */
  sessionType?: string
}

function startWorker(start: WorkerStart): Promise<number> {
  const id = process.env.ASM_RUN
  if (id === undefined) return runWorker(start)
  // The program that starts a worker in the background created its run, so the cockpit also shows a failed start.
  delete process.env.ASM_RUN
  const run = new WorkerControl(RunFolder.open(mainProjectFolder(findSettings(process.cwd())), id))
  return run.live(async () => {
    try {
      return await runWorker(start, run)
    } catch (error) {
      // The log must have the reason before the run ends.
      console.error(error instanceof UserError ? error.message : error)
      return 1
    }
  })
}

async function runWorker({ name, values, person, sessionType: otherSessionType }: WorkerStart, background?: WorkerControl): Promise<number> {
  if (values.prompt !== undefined || values.keep) throw new UserError('A worker does not support --prompt or --keep.')
  const control = parseControl({ autonomy: values.autonomy, permission_mode: values['permission-mode'] })
  const { project, workspace } = findFolders(values)
  const squadWorker = loadSquadWorker(project, name, values.as)
  if (!squadWorker && values.as !== undefined) throw new UserError('Use --as only with an agent of a squad: asm run <squad>/<agent> --as <name>')
  const worker = squadWorker?.worker ?? loadWorker(project, name)
  // The agent can call lpm in its session. These calls must have its identity, not the identity of the person.
  process.env.LPM_USER = worker.identity
  // Git uses this name for each commit, so that a review can find who wrote it.
  process.env.GIT_AUTHOR_NAME = worker.identity
  const guardrails = {
    disable: [...worker.guardrails.disable, ...values['guardrails-disable']],
    enable: [...worker.guardrails.enable, ...values['guardrails-enable']],
  }
  const sessionType = loadChangedType(project, otherSessionType ?? worker.session_type, values)
  const boardFolder = mainProjectFolder(project)
  new BoardLocation(boardFolder, worker.board ?? sessionType.board).share()
  await AgentPackage.prepare([sessionType, ...worker.route.map(({ set }) => ({ ...sessionType, ...set }))], person)
  const access = ModelAccess.forWorker(sessionType, worker.route, person)
  await access.prepare()
  access.share()
  const config = loadProjectConfig(project)
  const changedWorker = { ...worker, guardrails }
  await new GuardrailPackages(GuardrailPackages.guardrailsOf(project, sessionType, changedWorker), config, workspace, person).prepare()
  const run = background ?? new WorkerControl(RunFolder.create(boardFolder, {
    ...(squadWorker?.member ?? { agent: basename(name, '.yml') }),
    session_type: sessionType.reference.toString(),
    model: new SessionModels(sessionType).reference(),
    folder: workspace,
  }))
  const work = () => new Worker({
    project: workspace,
    settingsFolder: project,
    boardFolder,
    worker: changedWorker,
    sessionType,
    control,
    tools: config.tools,
    index: conversationIndex(project),
    run,
  }).run()
  return background ? work() : run.live(work)
}

/** All worktrees use the index of the main checkout, because a worktree can go away. */
function conversationIndex(project: string): ConversationIndex {
  return new ConversationIndex(lookForProject(mainProjectFolder(project)) ?? project)
}

/** An agent of a squad, with its settings. */
interface SquadWorker {
  worker: WorkerConfig
  member: SquadMember
}

/** `text` is <squad>/<agent>. For the name or the path of a worker file, this function returns nothing. */
function loadSquadWorker(project: string, text: string, copy?: string): SquadWorker | undefined {
  const [, squad, agent] = /^([^/]+)\/([^/]+)$/.exec(text) ?? []
  if (!squad || !agent || existsSync(text)) return undefined
  const file = new SquadFile(project, squad, mainProjectFolder(project))
  new SquadRunner(file).join(agent, copy)
  return { worker: file.worker(agent, copy), member: file.member(agent, copy) }
}

interface Folders {
  /** The folder with the settings: session types, guardrails and tools. */
  project: string
  /** The folder where the agent works. */
  workspace: string
}

function findFolders(values: Values): Folders {
  const current = process.cwd()
  const project = findSettings(current)
  const name = values.worktree
  if (name === undefined) return { project, workspace: workspaceFolder(project, current) }
  const settings = loadProjectConfig(project).worktree
  const options = { project: mainProjectFolder(project), name, settings }
  return { project, workspace: findWorktree(options) ?? createWorktree({ ...options, link: !values['no-link'] }) }
}

function loadChangedType(project: string, name: string, values: Values): SessionType {
  const sessionType = loadSessionType(project, name)
  const overridesFile = values['overrides-file']
  return overridesFile ? applyOverrides(sessionType, overridesFile) : sessionType
}

function parseArguments(argv: string[]) {
  try {
    return parseArgs({
      args: normalizeArguments(argv),
      allowPositionals: true,
      options: {
        prompt: { type: 'string', short: 'p' },
        worker: { type: 'string', short: 'w' },
        'overrides-file': { type: 'string' },
        'guardrails-disable': { type: 'string', multiple: true, default: [] },
        'guardrails-enable': { type: 'string', multiple: true, default: [] },
        autonomy: { type: 'string' },
        'permission-mode': { type: 'string' },
        keep: { type: 'boolean', default: false },
        worktree: { type: 'string' },
        as: { type: 'string' },
        'no-link': { type: 'boolean', default: false },
        person: { type: 'string' },
        board: { type: 'string' },
        target: { type: 'string', multiple: true, default: [] },
        interactive: { type: 'boolean', short: 'i', default: false },
        'test-command': { type: 'string' },
        yes: { type: 'boolean', short: 'y', default: false },
        help: { type: 'boolean', short: 'h' },
      },
    })
  } catch (error) {
    throw new UserError(`${error instanceof Error ? error.message : error}\n\n${USAGE}`, { cause: error })
  }
}

const LIST_OPTIONS = ['--guardrails-disable', '--guardrails-enable']

/** parseArgs supports no short option of two letters, and no list of values after one option. */
function normalizeArguments(argv: string[]): string[] {
  let listOption: string | undefined
  return argv.flatMap((argument) => {
    if (LIST_OPTIONS.includes(argument)) {
      listOption = argument
      return []
    }
    if (argument.startsWith('-')) listOption = undefined
    if (listOption) return [`${listOption}=${argument}`]
    return [argument === '-of' ? '--overrides-file' : argument]
  })
}

function reportResult({ exitCode, failures }: SessionResult): number {
  for (const { name, reason } of failures) console.error(`Guardrail "${name}" failed: ${reason}`)
  return exitCode === 0 && failures.length > 0 ? 1 : exitCode
}

function printSessionTypes(project: string): void {
  new Table(listSessionTypes(project).map((type) => [type.name, type.description, flavorsText(type)])).print()
}

/** Each session type of the project and each ready-made type, alone and with each one of its flavors. */
function selectableNames(project: string): string[] {
  const own = listSessionTypes(project)
  const readyMade = new Templates().sessionTypes().filter(({ name }) => !own.some((type) => type.name === name))
  return [...own, ...readyMade].flatMap(({ name, flavors }) => [name, ...Object.keys(flavors).map((flavor) => `${name}+${flavor}`)])
}

function flavorsText({ flavors }: SessionType): string {
  return Object.keys(flavors).map((name) => `+${name}`).join(' ')
}

try {
  process.exitCode = await main(process.argv.slice(2))
} catch (error) {
  if (!(error instanceof UserError)) throw error
  console.error(error.message)
  process.exitCode = 1
}
