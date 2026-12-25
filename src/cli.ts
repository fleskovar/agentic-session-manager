#!/usr/bin/env node
import { parseArgs } from 'node:util'
import { applyOverrides, findProject, listSessionTypes, loadProjectConfig, loadSessionType, UserError } from './config.ts'
import { loadGuardrails, selectGuardrails } from './guardrails/config.ts'
import { runSession, type SessionResult } from './session.ts'

const USAGE = `Usage
  agent session list                    Print the session types of the project
  agent session guardrails <name>       Print the guardrails of a session type
  agent session new <name> [options]    Start OpenCode with a session type

Options
  -p, --prompt <text>            Do one task with no person present, then exit
  -of, --overrides-file <path>   Replace settings of the session type for this session
  --guardrails-disable <names>   Do not run these guardrails in this session
  --guardrails-enable <names>    Also run these guardrails in this session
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
  if (group === 'session' && command === 'guardrails' && name) {
    const project = findProject(process.cwd())
    printGuardrails(project, loadSessionType(project, name).guardrails)
    return 0
  }
  if (group === 'session' && command === 'new' && name) {
    const project = findProject(process.cwd())
    const sessionType = loadSessionType(project, name)
    const overridesFile = values['overrides-file']
    const changedType = overridesFile ? applyOverrides(sessionType, overridesFile) : sessionType
    const names = selectGuardrails(changedType.guardrails, { enable: values['guardrails-enable'], disable: values['guardrails-disable'] })
    const result = await runSession({
      project,
      sessionType: changedType,
      guardrails: loadGuardrails(project, names),
      tools: loadProjectConfig(project).tools,
      prompt: values.prompt,
      keepFolder: values.keep,
    })
    return reportResult(result)
  }
  throw new UserError(`Unknown command: ${positionals.join(' ')}\n\n${USAGE}`)
}

function parseArguments(argv: string[]) {
  try {
    return parseArgs({
      args: normalizeArguments(argv),
      allowPositionals: true,
      options: {
        prompt: { type: 'string', short: 'p' },
        'overrides-file': { type: 'string' },
        'guardrails-disable': { type: 'string', multiple: true, default: [] },
        'guardrails-enable': { type: 'string', multiple: true, default: [] },
        keep: { type: 'boolean', default: false },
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
  printTable(listSessionTypes(project).map(({ name, description }) => [name, description]))
}

function printGuardrails(project: string, names: string[]): void {
  printTable(loadGuardrails(project, names).map(({ name, hooks, description }) => [name, hooks.join(','), description]))
}

function printTable(rows: string[][]): void {
  const widths = rows.reduce<number[]>((all, row) => row.map((cell, column) => Math.max(all[column] ?? 0, cell.length)), [])
  for (const row of rows) console.log(row.map((cell, column) => cell.padEnd(widths[column] ?? 0)).join('  ').trimEnd())
}

try {
  process.exitCode = await main(process.argv.slice(2))
} catch (error) {
  if (!(error instanceof UserError)) throw error
  console.error(error.message)
  process.exitCode = 1
}
