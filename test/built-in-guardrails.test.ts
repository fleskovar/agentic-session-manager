import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { chmodSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { GuardrailEngine } from '../src/application/guardrail-engine.ts'
import { isBlocked } from '../src/domain/guardrail.ts'
import { CSharpTests } from '../src/infrastructure/guardrails/csharp-tests.ts'
import { createFolder } from './support.ts'

process.env.XDG_STATE_HOME = createFolder({})

type Setup = { files: Record<string, string>; options: Record<string, unknown>; tools?: Record<string, string> }

/** Starts one guardrail in a git project. `stop` returns "allow", or the reason of the block. */
async function start(use: string, { files, options, tools = {} }: Setup) {
  const project = createFolder(files)
  execFileSync('git', ['init', '--quiet'], { cwd: project })
  const folder = createFolder({})
  await GuardrailEngine.start(folder, { project, canAskForHelp: false, tools, guardrails: [{ name: use, use, hooks: ['start', 'stop'], maxBlocks: 100, options }] })
  const engine = await GuardrailEngine.load(folder)
  const stop = async () => {
    const decision = await engine.stop('s')
    return isBlocked(decision) ? decision.reason : 'allow'
  }
  return { project, stop, write: (path: string, content: string) => writeFileSync(join(project, path), content) }
}

/** A program that writes its arguments to calls.txt in the current folder, and then runs `script`. */
function fakeTool(script = ''): string {
  const file = join(createFolder({ tool: `#!/bin/sh\necho "$@" >> calls.txt\n${script}\n` }), 'tool')
  chmodSync(file, 0o755)
  return file
}

describe('coverage-floor', () => {
  const coverage = (max_decrease?: number) => start('coverage-floor', { files: { 'report.txt': 'a.py 10%\nTOTAL 80%\n' }, options: { run: 'cat report.txt', max_decrease } })

  test('a lower coverage blocks with both values', async () => {
    const { stop, write } = await coverage()
    assert.equal(await stop(), 'allow')
    write('report.txt', 'TOTAL 79%')
    assert.match(await stop(), /coverage is 79%\. At the start it was 80%/)
  })

  test('the limit is inclusive, also with decimals', async () => {
    const { stop, write } = await coverage(0.1)
    write('report.txt', 'TOTAL 79.9%')
    assert.equal(await stop(), 'allow')
    write('report.txt', 'TOTAL 79.89%')
    assert.match(await stop(), /79\.89%/)
  })

  test('a command that fails or prints no coverage blocks', async () => {
    const { stop, write, project } = await coverage()
    write('report.txt', 'nothing')
    assert.match(await stop(), /printed no coverage/)
    rmSync(join(project, 'report.txt'))
    assert.match(await stop(), /failed with exit code 1/)
  })

  test('the session does not start without a first value', async () => {
    await assert.rejects(start('coverage-floor', { files: {}, options: { run: 'echo none' } }), /printed no coverage/)
  })
})

describe('python-tests', () => {
  const python = (script: string) => start('python-tests', { files: {}, options: { args: '-q' }, tools: { python: fakeTool(script) } })

  test('it runs pytest with testmon, and keeps the data outside the project', async () => {
    const { stop, project } = await python('echo "$TESTMON_DATAFILE" > data.txt')
    assert.equal(await stop(), 'allow')
    assert.match(readFileSync(join(project, 'calls.txt'), 'utf8'), /-m pytest --testmon -q\n$/)
    assert.ok(readFileSync(join(project, 'data.txt'), 'utf8').startsWith(process.env.XDG_STATE_HOME!))
  })

  test('exit code 5, no test selected, allows, and exit code 1 blocks', async () => {
    assert.equal(await (await python('[ "$1" = -c ] || exit 5')).stop(), 'allow')
    assert.match(await (await python('[ "$1" = -c ] || { echo FAILED test_a; exit 1; }')).stop(), /FAILED test_a/)
  })

  test('each value of args has its own data, because testmon does not run a passed test again', async () => {
    const project = createFolder({})
    const dataFile = async (args?: string) => {
      const folder = createFolder({})
      const tools = { python: fakeTool('echo "$TESTMON_DATAFILE" > data.txt') }
      await GuardrailEngine.start(folder, { project, canAskForHelp: false, tools, guardrails: [{ name: 'tests', use: 'python-tests', hooks: ['start', 'stop'], maxBlocks: 3, options: { args } }] })
      await (await GuardrailEngine.load(folder)).stop('s')
      return readFileSync(join(project, 'data.txt'), 'utf8').trim()
    }
    const [all, unit, api, unitAgain] = [await dataFile(), await dataFile('tests/unit'), await dataFile('tests/api'), await dataFile('tests/unit')]
    assert.equal(new Set([all, unit, api]).size, 3)
    assert.equal(unit, unitAgain)
    assert.match(all ?? '', /\/testmon\.sqlite$/)
  })

  test('the session does not start without testmon', async () => {
    await assert.rejects(python('exit 1'), /agent guardrails install/)
  })
})

const csproj = (content: string) => `<Project Sdk="Microsoft.NET.Sdk"><ItemGroup>${content}</ItemGroup></Project>`
const reference = (path: string) => `<ProjectReference Include="${path}" />`
const TEST_SDK = '<PackageReference Include="Microsoft.NET.Test.Sdk" Version="17.12.0" />'

/** A.Tests uses A. B.Tests uses B, and B uses A. */
const SOLUTION = {
  '.gitignore': 'bin/\nobj/\ncalls.txt\n',
  'README.md': 'text',
  'Directory.Build.props': '<Project />',
  'src/A/A.csproj': csproj(''),
  'src/A/A.cs': 'a',
  'src/B/B.csproj': csproj(reference('..\\A\\A.csproj') + '<Compile Include="..\\Shared\\*.cs" />'),
  'src/B/B.cs': 'b',
  'src/Shared/S.cs': 's',
  'test/A.Tests/A.Tests.csproj': csproj(TEST_SDK + reference('..\\..\\src\\A\\A.csproj')),
  'test/B.Tests/B.Tests.csproj': csproj(TEST_SDK + reference('..\\..\\src\\B\\B.csproj')),
}

describe('csharp-tests', () => {
  const testedProjects = async (changed: string, content = 'changed') => {
    const { stop, write, project } = await start('csharp-tests', { files: SOLUTION, options: {}, tools: { dotnet: fakeTool() } })
    write(changed, content)
    assert.equal(await stop(), 'allow')
    const calls = join(project, 'calls.txt')
    return existsSync(calls) ? readFileSync(calls, 'utf8').trim().split('\n').map((line) => /(\w)\.Tests\.csproj/.exec(line)?.[1]).join('') : ''
  }

  for (const [changed, expected] of [['src/B/B.cs', 'B'], ['src/A/A.cs', 'AB'], ['src/A/New.cs', 'AB'], ['src/Shared/S.cs', 'B'], ['Directory.Build.props', 'AB'], ['README.md', ''], ['Unknown.cs', 'AB']] as const) {
    test(`a change in ${changed} runs the test projects "${expected}"`, async () => {
      assert.equal(await testedProjects(changed), expected)
    })
  }

  test('a failed project runs again until it passes, and a passed project does not', async () => {
    const { stop, write, project } = await start('csharp-tests', { files: SOLUTION, options: {}, tools: { dotnet: fakeTool('grep -q good src/B/B.cs') } })
    write('src/B/B.cs', 'bad')
    assert.match(await stop(), /failed with exit code 1: .*B\.Tests\.csproj/)
    assert.match(await stop(), /failed with exit code 1: .*B\.Tests\.csproj/)
    write('src/B/B.cs', 'good')
    assert.equal(await stop(), 'allow')
    rmSync(join(project, 'calls.txt'))
    assert.equal(await stop(), 'allow')
    assert.equal(existsSync(join(project, 'calls.txt')), false)
  })

  test('the index of the user does not change', async () => {
    const { stop, write, project } = await start('csharp-tests', { files: SOLUTION, options: {}, tools: { dotnet: fakeTool() } })
    write('src/A/A.cs', 'changed')
    await stop()
    assert.equal(execFileSync('git', ['diff', '--cached', '--name-only'], { cwd: project, encoding: 'utf8' }), '')
  })

  test('the session does not start without a test project', async () => {
    await assert.rejects(start('csharp-tests', { files: { 'A.csproj': csproj('') }, options: {} }), /No C# test project/)
  })

  test('a file belongs to the project in the deepest folder', () => {
    const project = (file: string, isTest: boolean) => ({ file, isTest, references: [], linkedFiles: [] })
    const projects = [project('Root.csproj', true), project('sub/Sub.csproj', true)]
    assert.deepEqual(CSharpTests.affectedTestProjects(projects, ['sub/a/x.cs']), ['sub/Sub.csproj'])
    assert.deepEqual(CSharpTests.affectedTestProjects(projects, ['other/x.cs']), ['Root.csproj'])
  })
})

const CDEC_FILES = {
  '.cdec/rules.yaml': 'language: python\nsource: src\nrules:\n  - { type: subclass-naming, id: naming, base: XBase, name_pattern: "Impl$" }\n',
  'src/app/__init__.py': '',
  'src/app/a.py': 'class XBase:\n    pass\n\n\ndef total(prices):\n    result = 0\n    for price in prices:\n        if price > 0:\n            result = result + price * 2\n    return result\n',
}
const COPY = 'def summary(values):\n    amount = 0\n    for value in values:\n        if value > 0:\n            amount = amount + value * 2\n    return amount\n'

describe('cdec', { skip: spawnSync('cdec', ['--version']).error ? 'cdec is not installed' : false, concurrency: 4 }, () => {
  const duplicates = { threshold: 0.8, min_tokens: 10 }

  test('a rule violation blocks with the issue from the report', async () => {
    const { stop, write } = await start('cdec', { files: CDEC_FILES, options: {} })
    assert.equal(await stop(), 'allow')
    write('src/app/c.py', 'from app.a import XBase\n\n\nclass Wrong(XBase):\n    pass\n')
    assert.match(await stop(), /app\/c\.py:4: Class 'app\.Wrong' inherits from 'XBase'[^]*\(rule naming, V-/)
  })

  test('new duplicate code blocks, and code that was a duplicate at the start does not', async () => {
    const isNew = await start('cdec', { files: CDEC_FILES, options: { duplicates } })
    assert.equal(await isNew.stop(), 'allow')
    isNew.write('src/app/d.py', COPY)
    assert.match(await isNew.stop(), /does the same job as/)

    const isOld = await start('cdec', { files: { ...CDEC_FILES, 'src/app/d.py': COPY }, options: { duplicates } })
    isOld.write('src/app/d.py', `# A comment moves the function.\n${COPY}`)
    assert.equal(await isOld.stop(), 'allow')
  })

  test('without "duplicates", duplicate code does not block', async () => {
    const { stop, write } = await start('cdec', { files: CDEC_FILES, options: {} })
    write('src/app/d.py', COPY)
    assert.equal(await stop(), 'allow')
  })

  test('an invalid rule file stops the start', async () => {
    await assert.rejects(start('cdec', { files: { ...CDEC_FILES, '.cdec/rules.yaml': 'language: python\nsource: src\nrules: [{ type: unknown, id: x }]\n' }, options: {} }), /unknown type/)
  })
})

// These tests use real tools. Example: AGENT_TEST_PYTHON=.venv/bin/python AGENT_TEST_DOTNET=dotnet npm test
const { AGENT_TEST_PYTHON: python, AGENT_TEST_DOTNET: dotnet } = process.env

test('real pytest-testmon runs only the affected tests', { skip: !python && 'AGENT_TEST_PYTHON is not set' }, async () => {
  const testFile = (name: string) => `import pathlib\nfrom ${name} import value\n\n\ndef test_${name}():\n    pathlib.Path("ran_${name}").touch()\n    assert value() == 1\n`
  const files = { 'a.py': 'def value():\n    return 1\n', 'b.py': 'def value():\n    return 1\n', 'test_a.py': testFile('a'), 'test_b.py': testFile('b') }
  const { stop, write, project } = await start('python-tests', { files, options: {}, tools: { python: python! } })
  const ran = () => ['a', 'b'].filter((name) => existsSync(join(project, `ran_${name}`))).join('')
  assert.equal(await stop(), 'allow')
  assert.equal(ran(), 'ab')
  for (const name of ['a', 'b']) rmSync(join(project, `ran_${name}`))

  write('a.py', 'def value():\n    return 2 + 0\n')
  assert.match(await stop(), /FAILED test_a\.py/)
  assert.equal(ran(), 'a')
  assert.match(await stop(), /FAILED test_a\.py/)
  // The size is different, because Python reuses its cache for a file with the same size and the same second.
  write('a.py', 'def value():\n    return 1 + 0 + 0\n')
  assert.equal(await stop(), 'allow')
  assert.equal(existsSync(join(project, '.testmondata')), false)
})

test('real dotnet runs only the affected test projects', { skip: !dotnet && 'AGENT_TEST_DOTNET is not set' }, async () => {
  const properties = '<PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup>'
  const real = (content: string) => `<Project Sdk="Microsoft.NET.Sdk">${properties}<ItemGroup>${content}</ItemGroup></Project>`
  const xunit = `${TEST_SDK}<PackageReference Include="xunit" Version="2.9.2" /><PackageReference Include="xunit.runner.visualstudio" Version="2.8.2" />`
  const library = (name: string, value: number) => `public static class ${name} { public static int Value() => ${value}; }`
  const testClass = (name: string) => `public class ${name}Tests { [Xunit.Fact] public void ${name}_is_one() => Xunit.Assert.Equal(1, ${name}.Value()); }`
  const { stop, write, project } = await start('csharp-tests', {
    files: {
      '.gitignore': 'bin/\nobj/\n',
      'src/A/A.csproj': real(''), 'src/A/A.cs': library('A', 1),
      'src/B/B.csproj': real(''), 'src/B/B.cs': library('B', 1),
      'test/A.Tests/A.Tests.csproj': real(xunit + reference('..\\..\\src\\A\\A.csproj')), 'test/A.Tests/T.cs': testClass('A'),
      'test/B.Tests/B.Tests.csproj': real(xunit + reference('..\\..\\src\\B\\B.csproj')), 'test/B.Tests/T.cs': testClass('B'),
    },
    options: {},
    tools: { dotnet: dotnet! },
  })
  write('src/A/A.cs', library('A', 2))
  assert.match(await stop(), /A_is_one/)
  write('src/A/A.cs', library('A', 1 + 0) + ' ')
  assert.equal(await stop(), 'allow')
  assert.equal(existsSync(join(project, 'test/B.Tests/bin')), false)
})
