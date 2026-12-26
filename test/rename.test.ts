import assert from 'node:assert/strict'
import { execFileSync, execSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { createFolder, runAgent, sessionFile } from './support.ts'

const SESSION = 'model: a/b\n'
const OLD_SESSION = '.agent_sessions/session_types/dev.session.yml'

/** The command that the message tells the user to run. */
function moveCommand(stderr: string): string {
  const command = /^ *(mv .*)$/m.exec(stderr)?.[1]
  assert.ok(command, stderr)
  return command
}

describe('a project of the earlier version, with the name "agent"', { concurrency: 4 }, () => {
  test('the package has the command asm only, and the help names no other command', async () => {
    const { name, bin } = JSON.parse(readFileSync(join(import.meta.dirname, '../package.json'), 'utf8'))
    assert.deepEqual([name, Object.keys(bin)], ['agentic-session-manager', ['asm']])
    const { stdout } = await runAgent(createFolder({}), ['--help'])
    const commands = stdout.split('\n\nOptions')[0]?.match(/^ {2}\S+/gm)?.map((line) => line.trim())
    assert.deepEqual([...new Set(commands)], ['asm'])
    assert.doesNotMatch(stdout, /\bagent (session|squad|run|worker|login|stats|guardrails|worktree|provider)\b/)
  })

  test('the old settings folder stops the command, also from a subfolder, and the message has the command that moves it', async () => {
    const project = createFolder({ [OLD_SESSION]: SESSION, 'src/deep/a.txt': '' })
    const stopped = await runAgent(join(project, 'src/deep'), ['session', 'list'])
    assert.equal(stopped.code, 1)
    execSync(moveCommand(stopped.stderr), { cwd: tmpdir() })
    const { code, stdout, stderr } = await runAgent(project, ['session', 'list'])
    assert.equal(code, 0, stderr)
    assert.match(stdout, /^dev/m)
  })

  test('no command creates a second settings folder', async () => {
    for (const command of [['session', 'add', 'developer', '--yes'], ['session', 'new', 'developer', '--prompt', 'x'], ['worker', 'new', 'night'], ['squad', 'new', 'shop', 'developer']]) {
      const project = createFolder({ [OLD_SESSION]: SESSION, 'package.json': '{"scripts":{"test":"true"}}' })
      const { code, stderr } = await runAgent(project, command)
      assert.equal(code, 1, command.join(' '))
      moveCommand(stderr)
      assert.ok(!existsSync(join(project, '.asm')), command.join(' '))
    }
  })

  test('a git worktree without settings finds the old folder of the main checkout', async () => {
    const project = createFolder({ [OLD_SESSION]: SESSION, '.gitignore': '.agent_sessions/\n' })
    const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd: project, stdio: 'pipe' })
    git('init', '--quiet')
    git('add', '.')
    git('commit', '--quiet', '--message', 'first')
    const tree = join(createFolder({}), 'tree')
    git('worktree', 'add', '--quiet', tree)
    const { code, stderr } = await runAgent(tree, ['session', 'add', 'developer', '--yes'])
    assert.equal(code, 1)
    assert.ok(moveCommand(stderr).includes(project), stderr)
    assert.ok(!existsSync(join(tree, '.asm')))
  })

  test('the new folder has priority when both exist', async () => {
    const project = createFolder({ [OLD_SESSION]: SESSION, [sessionFile('new')]: SESSION })
    const { code, stdout } = await runAgent(project, ['session', 'list'])
    assert.equal(code, 0)
    assert.match(stdout, /^new/m)
    assert.doesNotMatch(stdout, /^dev/m)
  })

  test('a worker file with the old command stops the start, and the message gives the new one', async () => {
    const project = createFolder({ [sessionFile('dev')]: SESSION })
    mkdirSync(join(project, '.asm/workers'))
    writeFileSync(join(project, '.asm/workers/night.yml'), 'session_type: dev\nidentity: RS-1\nprovider: { command: [agent, provider, lpm] }\n')
    const { code, stderr } = await runAgent(project, ['run', 'night'])
    assert.equal(code, 1)
    assert.match(stderr, /night\.yml[^]*provider\.command.*\[asm, provider, lpm\]/)
  })
})
