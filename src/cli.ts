#!/usr/bin/env node
import { parseArgs } from 'node:util'
import { applyOverrides, findProject, listSessionTypes, loadSessionType, UserError } from './config.ts'
import { runSession } from './session.ts'

const USAGE = `Usage
  agent session list                    Print the session types of the project
  agent session new <name> [options]    Start OpenCode with a session type

Options
  -p, --prompt <text>            Do one task with no person present, then exit
  -of, --overrides-file <path>   Replace settings of the session type for this session
  --keep                         Keep the session folder and print its path
  -h, --help                     Print this text`

async function main(argv: string[]): Promise<number> {
  const { values, positionals } = parseArguments(argv)
  const [group, command, name] = positionals
  if (values.help || !group) {
    console.log(USAGE)
    return 0
  }
  if (group === 'session' && command === 'list') {
    printSessionTypes(findProject(process.cwd()))
    return 0
  }
  if (group === 'session' && command === 'new' && name) {
    const project = findProject(process.cwd())
    const sessionType = loadSessionType(project, name)
    const overridesFile = values['overrides-file']
    return runSession({
      project,
      sessionType: overridesFile ? applyOverrides(sessionType, overridesFile) : sessionType,
      prompt: values.prompt,
      keepFolder: values.keep,
    })
  }
  throw new UserError(`Unknown command: ${positionals.join(' ')}\n\n${USAGE}`)
}

function parseArguments(argv: string[]) {
  try {
    return parseArgs({
      // parseArgs supports short options of one letter only.
      args: argv.map((argument) => (argument === '-of' ? '--overrides-file' : argument)),
      allowPositionals: true,
      options: {
        prompt: { type: 'string', short: 'p' },
        'overrides-file': { type: 'string' },
        keep: { type: 'boolean', default: false },
        help: { type: 'boolean', short: 'h' },
      },
    })
  } catch (error) {
    throw new UserError(`${error instanceof Error ? error.message : error}\n\n${USAGE}`, { cause: error })
  }
}

function printSessionTypes(project: string): void {
  const sessionTypes = listSessionTypes(project)
  const width = Math.max(0, ...sessionTypes.map(({ name }) => name.length))
  for (const { name, description } of sessionTypes) console.log(`${name.padEnd(width)}  ${description}`.trimEnd())
}

try {
  process.exitCode = await main(process.argv.slice(2))
} catch (error) {
  if (!(error instanceof UserError)) throw error
  console.error(error.message)
  process.exitCode = 1
}
