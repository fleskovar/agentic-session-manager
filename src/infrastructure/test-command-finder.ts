import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

/** The scripts of package.json that check the code, from the fastest to the slowest. */
const CHECK_SCRIPTS = ['typecheck', 'lint', 'test']
const PYTHON_FILES = ['pyproject.toml', 'setup.py', 'setup.cfg', 'requirements.txt', 'pytest.ini', 'tox.ini']
const UNITY_FILE = 'ProjectSettings/ProjectVersion.txt'
/** `unity test` ends with exit code 6 when an editor has the project open. That editor then runs the tests. */
const UNITY_TESTS = 'unity test --mode EditMode --output "$(mktemp -d)/results.xml" || { test $? -eq 6 && unity command test run --mode editor; }'

export const TEST_COMMAND_QUESTION = 'Command that runs the tests'

/** Finds the commands that check a project. It looks only at the files in the project folder. */
export class TestCommandFinder {
  /** Returns an empty text when it finds no command. */
  find(project: string): string {
    // Unity generates .NET solution files, but `dotnet test` cannot run them.
    const dotnetOrUnity = existsSync(join(project, UNITY_FILE)) ? [UNITY_TESTS] : this.#dotnet(project)
    return [...this.#node(project), ...this.#python(project), ...dotnetOrUnity].join(' && ')
  }

  #node(project: string): string[] {
    const { scripts = {} } = JSON.parse(this.#read(project, 'package.json') || '{}') as { scripts?: Record<string, string> }
    return CHECK_SCRIPTS
      .filter((name) => scripts[name] && !scripts[name].includes('no test specified'))
      .map((name) => (name === 'test' ? 'npm test' : `npm run ${name}`))
  }

  #python(project: string): string[] {
    if (!PYTHON_FILES.some((file) => existsSync(join(project, file)))) return []
    const python = this.#pythonCommand(project)
    const settings = this.#read(project, 'pyproject.toml')
    return [
      ...(settings.includes('[tool.ruff') || existsSync(join(project, 'ruff.toml')) ? [`${python} -m ruff check`] : []),
      ...(settings.includes('[tool.mypy') || existsSync(join(project, 'mypy.ini')) ? [`${python} -m mypy .`] : []),
      // pytest ends with exit code 5 when a new project has no test.
      `{ ${python} -m pytest -q || test $? -eq 5; }`,
    ]
  }

  #pythonCommand(project: string): string {
    if (existsSync(join(project, 'uv.lock'))) return 'uv run python'
    return existsSync(join(project, '.venv/bin/python')) ? '.venv/bin/python' : 'python3'
  }

  #dotnet(project: string): string[] {
    return readdirSync(project).some((name) => /\.(slnx?|csproj)$/.test(name)) ? ['dotnet test'] : []
  }

  #read(project: string, name: string): string {
    const file = join(project, name)
    return existsSync(file) ? readFileSync(file, 'utf8') : ''
  }
}
