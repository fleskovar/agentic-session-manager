import { spawnSync } from 'node:child_process'
import { appendFileSync, cpSync, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, symlinkSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import type { WorktreeSettings } from '../domain/project.ts'
import { UserError } from '../domain/user-error.ts'
import { findProject, lookForProject } from '../infrastructure/settings.ts'

export interface WorktreeOptions {
  /** The project folder in the main worktree. */
  project: string
  name: string
  settings: WorktreeSettings
  /** False makes an independent environment: no link, no copy, and the "install" commands. */
  link: boolean
}

/** Creates a worktree with a new branch of the same name, or with the existing branch. Returns the project folder in it. */
export function createWorktree(options: WorktreeOptions): string {
  const { project, name } = options
  const root = worktreeRoot(options)
  const target = projectFolderIn(root, project)
  if (existsSync(root)) throw new UserError(`${root} exists already.`)

  const isNewBranch = !tryGit(project, 'rev-parse', '--verify', `refs/heads/${name}`)
  runGit(project, 'worktree', 'add', ...(isNewBranch ? ['-b', name, root] : [root, name]))
  try {
    prepare(options, target)
  } catch (error) {
    // This function created the folder and the branch, so they contain no work of the user.
    tryGit(project, 'worktree', 'remove', '--force', root)
    if (isNewBranch) tryGit(project, 'branch', '-D', name)
    throw error
  }
  return target
}

/** The project folder in the worktree, or nothing when the worktree does not exist. */
export function findWorktree(options: Omit<WorktreeOptions, 'link'>): string | undefined {
  const root = worktreeRoot(options)
  if (!existsSync(root)) return undefined
  if (!worktreePaths(options.project).includes(realpathSync(root))) throw new UserError(`${root} exists, but it is not a worktree of this repository.`)
  return projectFolderIn(root, options.project)
}

/** The same folder in the main worktree. A linked worktree has no files that git ignores, such as the board. */
export function mainProjectFolder(folder: string): string {
  const [main] = worktreePaths(folder)
  return main ? projectFolderIn(main, folder) : folder
}

/** The project of this folder, or the main worktree when git does not track the settings. */
export function findSettings(folder: string): string {
  return lookForSettings(folder) ?? findProject(folder)
}

/** As findSettings, but a folder without settings gives nothing. */
export function lookForSettings(folder: string): string | undefined {
  return lookForProject(folder) ?? lookForProject(mainProjectFolder(folder))
}

/** The folder of `project` in the worktree that contains `current`. The settings can come from a different worktree. */
export function workspaceFolder(project: string, current: string): string {
  const root = tryGit(current, 'rev-parse', '--show-toplevel')
  return root && root !== tryGit(project, 'rev-parse', '--show-toplevel') ? projectFolderIn(root, project) : project
}

function prepare({ project, settings, link }: WorktreeOptions, target: string): void {
  if (link) {
    for (const path of settings.copy) place(project, target, path, (source, destination) => cpSync(source, destination, { recursive: true, verbatimSymlinks: true }))
    for (const path of settings.link) {
      place(project, target, path, symlinkSync)
      ignoreLink(target, path)
    }
  }
  for (const command of [...(link ? [] : settings.install), ...settings.run]) {
    console.error(`Worktree: ${command}`)
    const { status, signal } = spawnSync(command, { cwd: target, shell: true, stdio: ['ignore', 2, 2] })
    if (status !== 0) throw new UserError(`The worktree command failed with ${signal ?? `exit code ${status}`}: ${command}`)
  }
}

function place(project: string, target: string, path: string, action: (source: string, destination: string) => void): void {
  const source = join(project, path)
  const destination = join(target, path)
  if (!existsSync(source)) {
    console.error(`Warning: ${path} does not exist in ${project}.`)
    return
  }
  if (lstatSync(destination, { throwIfNoEntry: false })) throw new UserError(`Git already put ${path} in the worktree. Remove it from "worktree" in config.yml.`)
  mkdirSync(dirname(destination), { recursive: true })
  action(source, destination)
}

/** A pattern such as "node_modules/" ignores a folder but not a link, and a worker would commit the link. */
function ignoreLink(target: string, path: string): void {
  if (tryGit(target, 'check-ignore', '--quiet', path) !== undefined) return
  const file = runGit(target, 'rev-parse', '--path-format=absolute', '--git-path', 'info/exclude')
  const prefix = runGit(target, 'rev-parse', '--show-prefix')
  const text = existsSync(file) ? readFileSync(file, 'utf8') : ''
  mkdirSync(dirname(file), { recursive: true })
  appendFileSync(file, `${text === '' || text.endsWith('\n') ? '' : '\n'}/${prefix}${path.replace(/\/+$/, '')}\n`)
}

function worktreeRoot({ project, name, settings }: Omit<WorktreeOptions, 'link'>): string {
  if (tryGit(project, 'check-ref-format', '--branch', name) === undefined) throw new UserError(`"${name}" is not a valid name for a git branch.`)
  const main = worktreePaths(project)[0]
  if (!main) throw new UserError(`${project} is not in a git repository. A worktree needs one.`)
  return settings.folder ? resolve(project, settings.folder, name) : join(dirname(main), `${basename(main)}-worktrees`, name)
}

/** The project can be a folder inside the repository. */
function projectFolderIn(root: string, folder: string): string {
  return join(root, runGit(folder, 'rev-parse', '--show-prefix'))
}

/** Git prints the main worktree first. */
function worktreePaths(folder: string): string[] {
  const output = tryGit(folder, 'worktree', 'list', '--porcelain') ?? ''
  return [...output.matchAll(/^worktree (.+)$/gm)].map(([, path = '']) => path)
}

function runGit(folder: string, ...args: string[]): string {
  const { status, stdout, stderr } = spawnSync('git', args, { cwd: folder, encoding: 'utf8' })
  if (status !== 0) throw new UserError(`"git ${args.join(' ')}" failed:\n${stderr}`)
  return stdout.trim()
}

function tryGit(folder: string, ...args: string[]): string | undefined {
  const { status, stdout } = spawnSync('git', args, { cwd: folder, encoding: 'utf8' })
  return status === 0 ? stdout.trim() : undefined
}
