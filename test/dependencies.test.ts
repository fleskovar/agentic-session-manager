import assert from 'node:assert/strict'
import { chmodSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { packageName } from '../src/application/guardrail-dependencies.ts'
import { createFolder, runAgent, sessionFile } from './support.ts'

// Requirement G7 of docs/spec/mvp.md. The package managers are fakes that keep their packages in a file.

const FAKE_PIP = `#!/usr/bin/env node
const fs = require('node:fs')
const [, , , , action, ...args] = process.argv
const names = args.filter((name) => !name.startsWith('-') && name !== 'json')
const file = __dirname + '/packages.json'
let packages = JSON.parse(fs.readFileSync(file, 'utf8'))
if (action === 'list') console.log(JSON.stringify(packages.map((name) => ({ name }))))
if (action === 'install') packages.push(...names.map((name) => name.split('>')[0]))
if (action === 'uninstall') packages = packages.filter((name) => !names.includes(name))
fs.writeFileSync(file, JSON.stringify(packages))
`

function createProject(python: string[], tools = 'tools: { python: ./bin/python }\n') {
  const project = createFolder({
    [sessionFile('dev')]: 'model: a/b\n',
    '.agent_sessions/config.yml': tools,
    '.agent_sessions/guardrails/tests/guardrail.yml': `use: command\noptions: { run: "true" }\ndependencies: { python: ${JSON.stringify(python)} }\n`,
    'bin/python': FAKE_PIP,
    'bin/packages.json': '["pytest"]',
  })
  chmodSync(join(project, 'bin/python'), 0o755)
  const env = { XDG_STATE_HOME: createFolder({}) }
  return {
    project,
    agent: (...args: string[]) => runAgent(project, ['guardrails', ...args], env),
    packages: () => JSON.parse(readFileSync(join(project, 'bin/packages.json'), 'utf8')) as string[],
  }
}

test('install adds only missing packages, and prune deletes only those when no guardrail needs them', async () => {
  const { project, agent, packages } = createProject(['pytest', 'pytest_testmon>=2'])
  const install = await agent('install', '--yes')
  assert.equal(install.code, 0, install.stderr)
  assert.deepEqual(packages(), ['pytest', 'pytest_testmon'])

  await agent('prune', '--yes')
  assert.deepEqual(packages(), ['pytest', 'pytest_testmon'])

  rmSync(join(project, '.agent_sessions/guardrails/tests'), { recursive: true })
  // pip accepts each spelling of the name. This fake accepts only one.
  writeFileSync(join(project, 'bin/packages.json'), '["pytest","pytest-testmon"]')
  const prune = await agent('prune', '--yes')
  assert.equal(prune.code, 0, prune.stderr)
  assert.deepEqual(packages(), ['pytest'])
  assert.match((await agent('prune', '--yes')).stdout, /python: nothing to delete/)
})

test('without --yes and without a terminal, nothing changes', async () => {
  const { agent, packages } = createProject(['ruff'])
  const { code, stderr } = await agent('install')
  assert.equal(code, 1)
  assert.match(stderr, /ruff[^]*--yes/)
  assert.deepEqual(packages(), ['pytest'])
})

test('Python packages need a configured Python', async () => {
  const { agent } = createProject(['ruff'], 'tools: {}\n')
  const { code, stderr } = await agent('install', '--yes')
  assert.equal(code, 1)
  assert.match(stderr, /tools\.python/)
})

test('the package name has no version', () => {
  assert.equal(packageName('Pytest_Cov[toml]>=5,<6', 'python'), 'pytest-cov')
  assert.equal(packageName('@scope/tool@1.2', 'npm'), '@scope/tool')
  assert.equal(packageName('eslint', 'npm'), 'eslint')
})
