import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, matchesGlob, normalize } from 'node:path'
import { z } from 'zod'
import { ALLOW, block, checkedOptions, isBlocked, type GuardrailAnswer, type GuardrailContext, type GuardrailEvent, type GuardrailResult } from '../../domain/guardrail.ts'
import { seconds } from './built-in-guardrail.ts'
import { TestGuardrail } from './test-guardrail.ts'

interface CSharpTestsOptions {
  args?: string
  timeout?: number
  test_projects?: string[]
}

interface CSharpProject {
  /** The path of the .csproj file from the repository folder. */
  file: string
  isTest: boolean
  /** Other .csproj files that this project uses. */
  references: string[]
  /** Files and globs outside the project folder, for example linked source files. */
  linkedFiles: string[]
}

/** Runs the test projects that a changed file affects, with "dotnet test". */
export class CSharpTests extends TestGuardrail {
  readonly options = z.strictObject({
    args: z.string().optional().describe('More arguments for `dotnet test`.'),
    timeout: seconds.optional(),
    test_projects: z.array(z.string()).optional().describe('The test projects that the check cannot find, as paths or patterns of `.csproj` files.'),
  }).describe('Runs only the C# test projects that the changes of the agent affect, with `dotnet test`.')

  check(event: GuardrailEvent, context: GuardrailContext): GuardrailAnswer {
    return event.hook === 'start' ? this.#start(context) : this.#runTests(context)
  }

  #start(context: GuardrailContext): GuardrailResult {
    const tree = this.#snapshot(context)
    if (!this.#readProjects(context, tree).some(({ isTest }) => isTest)) {
      return block('No C# test project found. A test project refers to Microsoft.NET.Test.Sdk, or it is in the option "test_projects".')
    }
    context.state.testedTree = tree
    return ALLOW
  }

  async #runTests(context: GuardrailContext): Promise<GuardrailResult> {
    const { args = '', timeout } = checkedOptions<CSharpTestsOptions>(context.options)
    const tree = this.#snapshot(context)
    const changes = this.#git(context.project, ['diff', '--no-renames', '--name-only', '--relative', String(context.state.testedTree), tree])
    const changedFiles = this.#lines(changes).filter((file) => !/(^|\/)(bin|obj)\//.test(file))
    const failures: string[] = []
    for (const file of CSharpTests.affectedTestProjects(this.#readProjects(context, tree), changedFiles)) {
      const command = `${context.tools.dotnet ?? 'dotnet'} test "${file}" ${args}`.trim()
      const result = this.testResult(command, await context.run(command, { timeoutSeconds: timeout }))
      if (isBlocked(result)) failures.push(result.reason)
    }
    if (failures.length > 0) return block(failures.join('\n\n'))
    context.state.testedTree = tree
    return ALLOW
  }

  /** The test projects that use a changed file, directly or through other projects. */
  static affectedTestProjects(projects: readonly CSharpProject[], changedFiles: readonly string[]): string[] {
    const affected = new Set<string>()
    for (const file of changedFiles) {
      const users = projects.filter((project) => CSharpTests.#owns(project, file, projects) || project.linkedFiles.some((linked) => matchesGlob(file, linked)))
      // Examples are Directory.Build.props and global.json. They can change all projects.
      const isShared = /\.(props|targets)$|(^|\/)(global\.json|nuget\.config|\.editorconfig|\.globalconfig)$/i.test(file) || (users.length === 0 && /\.(cs|csproj|sln|slnx)$/i.test(file))
      for (const { file: name } of isShared ? projects : users) affected.add(name)
    }
    // A Set also visits the items that the loop adds.
    for (const name of affected) {
      for (const user of projects) if (user.references.includes(name.toLowerCase())) affected.add(user.file)
    }
    return projects.filter(({ file, isTest }) => isTest && affected.has(file)).map(({ file }) => file).sort()
  }

  /** A project contains each file below its folder, except the files of a project in a deeper folder. */
  static #owns(project: CSharpProject, file: string, projects: readonly CSharpProject[]): boolean {
    const folders = projects.map(({ file: name }) => dirname(name)).filter((folder) => folder === '.' || file.startsWith(`${folder}/`))
    const deepest = folders.reduce((longest, folder) => (folder !== '.' && folder.length > longest.length ? folder : longest), '.')
    return folders.length > 0 && dirname(project.file) === deepest
  }

  // ponytail: reads the XML with regular expressions, so it does not evaluate MSBuild conditions or properties.
  // If a solution needs them, use "dotnet msbuild -getItem:ProjectReference".
  #readProjects(context: GuardrailContext, tree: string): CSharpProject[] {
    const { test_projects = [] } = checkedOptions<CSharpTestsOptions>(context.options)
    const root = context.project
    const files = this.#lines(this.#git(root, ['ls-tree', '-r', '--name-only', tree])).filter((file) => file.endsWith('.csproj') && existsSync(join(root, file)))
    return files.map((file) => {
      const xml = readFileSync(join(root, file), 'utf8').replace(/<!--[^]*?-->/g, '')
      const paths = [...xml.matchAll(/\b(?:Include|Project)\s*=\s*"([^"]+)"/g)].flatMap(([, value = '']) => value.split(';'))
        .map((path) => normalize(join(dirname(file), path.trim().replace(/\$\([^)]*\)/g, '').replaceAll('\\', '/'))))
      return {
        file,
        isTest: /Microsoft\.NET\.Test\.Sdk|MSTest\.Sdk|<IsTestProject>\s*true/i.test(xml) || test_projects.some((glob) => matchesGlob(file, glob)),
        references: paths.filter((path) => path.endsWith('.csproj')).map((path) => path.toLowerCase()),
        linkedFiles: paths.filter((path) => !path.endsWith('.csproj') && path.includes('/') && !path.startsWith(`${dirname(file)}/`)),
      }
    })
  }

  /** Writes all files that git does not ignore to a git tree. A separate index keeps the index of the user. */
  #snapshot({ project, folder }: GuardrailContext): string {
    const env = { ...process.env, GIT_INDEX_FILE: join(folder, 'index') }
    this.#git(project, ['add', '--all', '.'], env)
    return this.#git(project, ['write-tree'], env).trim()
  }

  #git(project: string, args: string[], env = process.env): string {
    return execFileSync('git', ['-c', 'core.quotePath=false', ...args], { cwd: project, env, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] })
  }

  #lines(text: string): string[] {
    return text.split('\n').filter(Boolean)
  }
}
