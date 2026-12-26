import assert from 'node:assert/strict'
import { rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { NpmPackages } from '../src/infrastructure/packages/npm-packages.ts'
import { PyprojectFile } from '../src/infrastructure/packages/pyproject-file.ts'
import { FakePython, fakePythonFiles, NO_PYTHON } from './fake-python.ts'
import { createFolder, runAgent, sessionFile } from './support.ts'

// Requirement G7 of docs/spec/mvp.md. The package manager is a fake that keeps its packages in a file.

function createProject(needed: string[], tools = 'tools: { python: ./bin/python }\n') {
  const project = createFolder({
    [sessionFile('dev')]: 'model: a/b\n',
    '.agent_sessions/config.yml': tools,
    '.agent_sessions/guardrails/tests/guardrail.yml': `use: command\noptions: { run: "true" }\ndependencies: { python: ${JSON.stringify(needed)} }\n`,
    ...fakePythonFiles(['pytest']),
  })
  const python = new FakePython(project)
  const env = { XDG_STATE_HOME: createFolder({}) }
  return {
    project,
    agent: (...args: string[]) => runAgent(project, ['guardrails', ...args], env),
    packages: () => python.packages(),
  }
}

test('install adds only missing packages, and prune deletes only those when no guardrail needs them', { skip: NO_PYTHON }, async () => {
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

test('without --yes and without a terminal, nothing changes', { skip: NO_PYTHON }, async () => {
  const { agent, packages } = createProject(['ruff'])
  const { code, stderr } = await agent('install')
  assert.equal(code, 1)
  assert.match(stderr, /ruff[^]*--yes/)
  assert.deepEqual(packages(), ['pytest'])
})

test('Python packages need a configured Python', { skip: NO_PYTHON }, async () => {
  const { agent } = createProject(['ruff'], 'tools: {}\n')
  const { code, stderr } = await agent('install', '--yes')
  assert.equal(code, 1)
  assert.match(stderr, /tools\.python/)
})

test('the package name has no version', () => {
  assert.equal(PyprojectFile.nameOf('Pytest_Cov[toml]>=5,<6'), 'pytest-cov')
  assert.equal(NpmPackages.nameOf('@scope/tool@1.2'), '@scope/tool')
  assert.equal(NpmPackages.nameOf('eslint'), 'eslint')
})
