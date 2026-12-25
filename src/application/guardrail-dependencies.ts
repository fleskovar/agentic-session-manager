import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { GuardrailDependencies } from '../domain/guardrail.ts'
import { UserError } from '../domain/user-error.ts'
import { guardrailNames, loadGuardrails } from '../infrastructure/guardrails/config.ts'
import { projectStateFolder } from '../infrastructure/state.ts'

type Ecosystem = 'python' | 'npm'

const ECOSYSTEMS: readonly Ecosystem[] = ['python', 'npm']

interface DependencyOptions {
  project: string
  tools: Record<string, string>
  confirm: (question: string) => Promise<boolean>
}

/** Installs what is missing, and records it, so that "prune" never deletes a dependency of the user. */
export async function installDependencies(options: DependencyOptions): Promise<void> {
  for (const ecosystem of ECOSYSTEMS) {
    const wanted = neededDependencies(options.project, ecosystem)
    if (wanted.length === 0) continue
    const present = presentPackages(options, ecosystem)
    const missing = wanted.filter((dependency) => !present.has(packageName(dependency, ecosystem)))
    if (missing.length === 0) {
      console.log(`${ecosystem}: all dependencies are available.`)
    } else if (await options.confirm(`Install these ${ecosystem} packages: ${missing.join(', ')}?`)) {
      runPackageManager(options, ecosystem, 'install', missing)
      const installed = [...readInstalled(options.project)[ecosystem], ...missing.map((dependency) => packageName(dependency, ecosystem))]
      writeInstalled(options.project, ecosystem, installed)
      console.log(`${ecosystem}: installed ${missing.join(', ')}.`)
    }
  }
}

export async function pruneDependencies(options: DependencyOptions): Promise<void> {
  for (const ecosystem of ECOSYSTEMS) {
    const installed = readInstalled(options.project)[ecosystem]
    const needed = new Set(neededDependencies(options.project, ecosystem).map((dependency) => packageName(dependency, ecosystem)))
    const unused = installed.filter((name) => !needed.has(name))
    if (unused.length === 0) {
      console.log(`${ecosystem}: nothing to delete.`)
    } else if (await options.confirm(`Delete these ${ecosystem} packages: ${unused.join(', ')}?`)) {
      runPackageManager(options, ecosystem, 'uninstall', unused)
      writeInstalled(options.project, ecosystem, installed.filter((name) => needed.has(name)))
      console.log(`${ecosystem}: deleted ${unused.join(', ')}.`)
    }
  }
}

function neededDependencies(project: string, ecosystem: Ecosystem): string[] {
  return [...new Set(loadGuardrails(project, guardrailNames(project)).flatMap(({ dependencies }) => dependencies[ecosystem]))]
}

/** The name without a version, for example "pytest" for "pytest>=8" and "@scope/tool" for "@scope/tool@1.2". */
export function packageName(dependency: string, ecosystem: Ecosystem): string {
  if (ecosystem === 'npm') return dependency.replace(/(?<=.)@.*$/, '')
  return normalizePythonName(/^[\w.-]+/.exec(dependency.trim())?.[0] ?? dependency)
}

/** pip treats "pytest_testmon" and "pytest-testmon" as the same package. */
function normalizePythonName(name: string): string {
  return name.toLowerCase().replace(/[-_.]+/g, '-')
}

function presentPackages({ project, tools }: DependencyOptions, ecosystem: Ecosystem): Set<string> {
  if (ecosystem === 'npm') {
    const file = join(project, 'package.json')
    if (!existsSync(file)) throw new UserError(`A guardrail needs npm packages, but ${file} does not exist.`)
    const { dependencies = {}, devDependencies = {} } = JSON.parse(readFileSync(file, 'utf8')) as Record<string, Record<string, string> | undefined>
    return new Set([...Object.keys(dependencies), ...Object.keys(devDependencies)])
  }
  const output = run(project, `${python(tools)} -m pip list --format json --disable-pip-version-check`, 'pipe')
  return new Set((JSON.parse(output) as { name: string }[]).map(({ name }) => normalizePythonName(name)))
}

function runPackageManager({ project, tools }: DependencyOptions, ecosystem: Ecosystem, action: 'install' | 'uninstall', packages: string[]): void {
  const names = packages.map((name) => `'${name.replaceAll("'", '')}'`).join(' ')
  if (ecosystem === 'npm') run(project, `npm ${action} --save-dev -- ${names}`)
  else run(project, `${python(tools)} -m pip ${action}${action === 'uninstall' ? ' --yes' : ''} -- ${names}`)
}

function python(tools: Record<string, string>): string {
  if (!tools.python) throw new UserError('Set "tools.python" in .agent_sessions/config.yml, for example .venv/bin/python. Without it, the packages could go into the Python of the system.')
  return tools.python
}

function run(project: string, command: string, stdout: 'pipe' | 2 = 2): string {
  const result = spawnSync(command, { cwd: project, shell: true, encoding: 'utf8', stdio: ['ignore', stdout, 2] })
  if (result.status !== 0) throw new UserError(`The command failed with exit code ${result.status}: ${command}`)
  return result.stdout ?? ''
}

/** Outside the project, because the installed packages can be different on each computer. */
function installedFile(project: string): string {
  return join(projectStateFolder(project), 'installed.json')
}

function readInstalled(project: string): GuardrailDependencies {
  const file = installedFile(project)
  return { python: [], npm: [], ...(existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as Partial<GuardrailDependencies>) : {}) }
}

function writeInstalled(project: string, ecosystem: Ecosystem, names: string[]): void {
  writeFileSync(installedFile(project), JSON.stringify({ ...readInstalled(project), [ecosystem]: [...new Set(names)].sort() }, null, 2))
}
