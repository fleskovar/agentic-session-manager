import { spawnSync } from 'node:child_process'
import { chmodSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const python3 = spawnSync('python3', ['-c', 'import pip, tomllib; print(pip.__path__[0])'], { encoding: 'utf8' })

/** The reason to skip a test that needs python3, or false. */
export const NO_PYTHON = python3.status !== 0 && 'python3 (3.11 or later) with pip is not available'

/**
 * A Python environment that installs nothing. "packages.json" has its packages, for example ["pytest==7.4"]. A package
 * without a version has version 99. "calls.txt" has one line for each call. The real python3 runs each text after "-c",
 * and it sees only these packages.
 */
const FAKE_PYTHON = `#!/usr/bin/env node
const fs = require('node:fs')
const { spawnSync } = require('node:child_process')
const [option, target, action, ...rest] = process.argv.slice(2)
const file = __dirname + '/packages.json'
const nameOf = (text) => /^[\\w.-]+/.exec(text)[0]
const isSame = (a, b) => nameOf(a).replace(/[-_.]+/g, '-') === nameOf(b).replace(/[-_.]+/g, '-')
let packages = JSON.parse(fs.readFileSync(file, 'utf8'))
fs.appendFileSync(__dirname + '/calls.txt', (option === '-c' ? 'text' : [target, action, ...rest].join(' ')) + '\\n')
if (option === '-c') {
  const site = fs.mkdtempSync(__dirname + '/site-')
  fs.symlinkSync(${JSON.stringify(python3.stdout?.trim())}, site + '/pip')
  for (const text of packages) {
    const [name, version = '99'] = text.split('==')
    // pip writes the folder name with "_", and Python searches for that name.
    const folder = site + '/' + name.replaceAll('-', '_') + '-' + version + '.dist-info'
    fs.mkdirSync(folder)
    fs.writeFileSync(folder + '/METADATA', 'Metadata-Version: 2.1\\nName: ' + name + '\\nVersion: ' + version + '\\n')
  }
  process.exit(spawnSync('python3', ['-S', '-c', target], { stdio: 'inherit', env: { ...process.env, PYTHONPATH: site } }).status)
}
const names = rest.filter((text) => !text.startsWith('-'))
packages = packages.filter((present) => !names.some((name) => isSame(name, present)))
if (action === 'install') packages.push(...names.map(nameOf))
fs.writeFileSync(file, JSON.stringify(packages))
`

/** The files of the environment, for createFolder. The setting for config.yml is "python: ./bin/python". */
export function fakePythonFiles(packages: string[]): Record<string, string> {
  return { 'bin/python': FAKE_PYTHON, 'bin/packages.json': JSON.stringify(packages), 'bin/calls.txt': '' }
}

export class FakePython {
  readonly #folder: string

  constructor(project: string) {
    this.#folder = join(project, 'bin')
    chmodSync(join(this.#folder, 'python'), 0o755)
  }

  packages(): string[] {
    return JSON.parse(readFileSync(join(this.#folder, 'packages.json'), 'utf8')) as string[]
  }

  calls(): string[] {
    return readFileSync(join(this.#folder, 'calls.txt'), 'utf8').split('\n').filter(Boolean)
  }
}
