import assert from 'node:assert/strict'
import { execFile, execFileSync } from 'node:child_process'
import { chmodSync, existsSync, globSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { NO_CLAUDE } from './claude-code.ts'
import { createFolder, runAgent, sessionFile } from './support.ts'

// Requirements H1 to H22, H38 and H43 of docs/specification.md, with the real apm.

const SETTINGS = '.claude/settings.local.json'
const RULES = '.claude/rules/asm-session'

const PACKAGE = {
  'kit/apm.yml': 'name: kit\nversion: 1.0.0\ndescription: Test package\nincludes: auto\n',
  'kit/.apm/skills/session-skill/SKILL.md': '---\nname: session-skill\ndescription: A skill of the session. Use when testing.\n---\nHello\n',
  'kit/.apm/agents/session-agent.agent.md': '---\nname: session-agent\ndescription: An agent of the session.\n---\nHello\n',
  'kit/.apm/instructions/always.instructions.md': '---\ndescription: Always\n---\nRULE-FOR-ALL [skill](../skills/session-skill/SKILL.md)\n',
  'kit/.apm/instructions/python.instructions.md': '---\ndescription: Python\napplyTo: "**/*.py"\n---\nRULE-FOR-PYTHON\n',
}
/** A server that a session type describes, and its form in the files of Claude Code. */
const mcpServer = (name: string, command: string) => ({
  setting: `{ name: ${name}, registry: false, transport: stdio, command: ${command}, args: [serve], env: { TOKEN: "\${MY_TOKEN}" } }`,
  entry: { type: 'stdio', command, args: ['serve'], env: { TOKEN: '${MY_TOKEN}' } },
})
const DEV = 'model: anthropic/some-model\ninstructions: TEXT-OF-THE-TYPE\napm: [../../kit]\n'
const PLAIN = 'model: anthropic/some-model\ninstructions: TEXT-OF-THE-TYPE\n'

interface ProjectOptions {
  /** The content of the session type "dev". */
  type?: string
  files?: Record<string, string>
  /** The files in the home folder of the person. */
  home?: Record<string, string>
  isRepository?: boolean
}

/** A committed project and an empty home folder, so no test reads or changes the files of the person. */
function createProject({ type = DEV, files = {}, home = {}, isRepository = true }: ProjectOptions = {}) {
  const project = createFolder({ ...PACKAGE, [sessionFile('dev')]: type, 'CLAUDE.md': 'PROJECT-TEXT\n', ...files })
  const homeFolder = createFolder(home)
  const env: Record<string, string> = { HOME: homeFolder, CLAUDE_CONFIG_DIR: '', LPM_BOARD_PATH: '', GIT_CONFIG_GLOBAL: '/dev/null' }
  const git = (...args: string[]) => execFileSync('git', args, { cwd: project, env: { ...process.env, ...env }, encoding: 'utf8' })
  if (isRepository) {
    git('init', '--quiet', '--initial-branch=main')
    git('add', '--all')
    git('-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '--quiet', '--message', 'Start')
  }
  const readJson = (path: string) => JSON.parse(readFileSync(path, 'utf8')) as Record<string, any>
  return {
    project,
    home: homeFolder,
    env,
    git,
    asm: (...args: string[]) => runAgent(project, ['claude', 'session', ...args], env),
    has: (path: string) => existsSync(join(project, path)),
    read: (path: string) => readFileSync(join(project, path), 'utf8'),
    write: (path: string, text: string) => writeFileSync(join(project, path), text),
    settings: () => readJson(join(project, SETTINGS)),
    state: () => readJson(join(homeFolder, '.claude.json')),
    /** The files of asm in the home folder. */
    installed: () => globSync('.asm/claude/**/*', { cwd: homeFolder }),
  }
}

/** A folder for PATH with only these programs. A text is the output of a stand-in. */
function programs(...names: (string | { name: string; output: string })[]): string {
  const folder = createFolder({})
  for (const program of ['node', ...names]) {
    if (typeof program === 'string') {
      symlinkSync(program === 'node' ? process.execPath : execFileSync('/usr/bin/which', [program], { encoding: 'utf8' }).trim(), join(folder, program))
    } else {
      writeFileSync(join(folder, program.name), `#!/bin/sh\necho '${program.output}'\n`)
      chmodSync(join(folder, program.name), 0o755)
    }
  }
  return folder
}

describe('asm claude session', { concurrency: 4 }, () => {
  test('H1, H2, H10, H17, H18: new installs the package outside the project, lists its folder and records its trust', async () => {
    const { asm, settings, state, git, project, home } = createProject({ home: { '.claude.json': JSON.stringify({ projects: { '/other': { x: 1 } }, theme: 'dark' }) } })
    const { code, stderr, stdout } = await asm('new', 'dev')
    assert.equal(code, 0, stderr)

    const [folder] = settings().permissions.additionalDirectories as [string]
    assert.ok(folder.startsWith(join(home, '.asm/claude/')), folder)
    assert.ok(existsSync(join(folder, '.claude/skills/session-skill/SKILL.md')))
    assert.ok(existsSync(join(folder, '.claude/agents/session-agent.md')))
    assert.deepEqual(state(), { projects: { '/other': { x: 1 }, [folder]: { hasTrustDialogAccepted: true } }, theme: 'dark' })
    assert.equal(git('status', '--porcelain'), '')
    assert.ok(!existsSync(join(project, 'apm.yml')))
    assert.match(stdout + stderr, /dev/)
    assert.match(stdout + stderr, /new conversation/i)
  })

  test('H19: the name of the folder with the skills is the name of the session type, because it becomes a prefix', async () => {
    const { asm, settings } = createProject({ type: `${PLAIN}flavors:\n  python: {}\n` })
    assert.equal((await asm('new', 'dev+python')).code, 0)
    assert.match((settings().permissions.additionalDirectories as string[])[0] ?? '', /\/python-dev$/)
  })

  test('H20: the instructions are in a private folder, with their conditions, and CLAUDE.md stays the same', async () => {
    const { asm, read, project, git } = createProject()
    assert.equal((await asm('new', 'dev')).code, 0)
    const texts = globSync('*.md', { cwd: join(project, RULES) }).map((name) => read(`${RULES}/${name}`))
    assert.ok(texts.some((text) => text.includes('RULE-FOR-ALL') && !text.includes('paths:')))
    assert.ok(texts.some((text) => text.includes('RULE-FOR-PYTHON') && text.includes('**/*.py')))
    const own = texts.find((text) => text.includes('TEXT-OF-THE-TYPE')) ?? ''
    assert.match(own, /AskUserQuestion/)
    assert.doesNotMatch(own, /tool `question`/)
    assert.equal(read('CLAUDE.md'), 'PROJECT-TEXT\n')
    assert.equal(git('status', '--porcelain'), '')
  })

  test('H20: a link in the instructions of a package names a file that exists', async () => {
    const { asm, read } = createProject()
    assert.equal((await asm('new', 'dev')).code, 0)
    const [, target = ''] = /\[skill\]\((.+)\)/.exec(read(`${RULES}/always.md`)) ?? []
    assert.match(readFileSync(target, 'utf8'), /name: session-skill/)
  })

  test('H5, H10, H11: end puts the settings and the state of the person back, and deletes the files of asm', async () => {
    const own = { permissions: { allow: ['Bash(ls)'], additionalDirectories: ['/mine'] }, env: { A: '1' } }
    const state = { projects: { '/other': { hasTrustDialogAccepted: true } } }
    const project = createProject({ home: { '.claude.json': JSON.stringify(state) } })
    mkdirSync(join(project.project, '.claude'))
    project.write(SETTINGS, JSON.stringify(own))
    const exclude = project.read('.git/info/exclude')

    assert.equal((await project.asm('new', 'dev')).code, 0)
    assert.notDeepEqual(project.settings(), own)
    const { code, stderr } = await project.asm('end')
    assert.equal(code, 0, stderr)
    assert.deepEqual(project.settings(), own)
    assert.deepEqual(project.state(), state)
    assert.ok(!project.has('.claude/rules'))
    assert.deepEqual(project.installed().filter((path) => path.endsWith('.md') || path.endsWith('.json')), [])
    assert.equal(project.read('.git/info/exclude'), exclude)
  })

  test('H5, H11: end leaves no folder .claude in a project that had none', async () => {
    const { asm, has, git } = createProject({ type: PLAIN })
    assert.equal((await asm('new', 'dev')).code, 0)
    assert.equal((await asm('end')).code, 0)
    assert.ok(!has('.claude'))
    assert.equal(git('status', '--porcelain', '--ignored'), '')
  })

  test('H10: git still tracks the skills and the rules of the project', async () => {
    const files = { '.claude/skills/mine/SKILL.md': 'MINE', '.claude/rules/mine.md': 'MINE' }
    const { asm, read, write, git } = createProject({ type: PLAIN, files })
    assert.equal((await asm('new', 'dev')).code, 0)
    write('.claude/rules/mine.md', 'CHANGED')
    assert.equal(git('status', '--porcelain').trim(), 'M .claude/rules/mine.md')
    assert.equal((await asm('end')).code, 0)
    assert.equal(read('.claude/skills/mine/SKILL.md'), 'MINE')
    assert.equal(read('.claude/rules/mine.md'), 'CHANGED')
  })

  test('H10: git still ignores the private settings after end, when the person approved a command during the session', async () => {
    const { asm, git, settings, write } = createProject({ type: PLAIN })
    assert.equal((await asm('new', 'dev')).code, 0)
    write(SETTINGS, JSON.stringify({ permissions: { ...settings().permissions, allow: ['Bash(ls)'] } }))
    assert.equal((await asm('end')).code, 0)
    assert.deepEqual(settings(), { permissions: { allow: ['Bash(ls)'] } })
    assert.equal(git('status', '--porcelain'), '')
  })

  test('H12: end keeps an entry that the person changed, and names it', async () => {
    const { asm, settings, write } = createProject({ type: PLAIN })
    assert.equal((await asm('new', 'dev')).code, 0)
    write(SETTINGS, JSON.stringify({ permissions: { additionalDirectories: ['/changed'] } }))
    const { code, stderr } = await asm('end')
    assert.equal(code, 0, stderr)
    assert.deepEqual(settings(), { permissions: { additionalDirectories: ['/changed'] } })
    assert.match(stderr, /permissions\.additionalDirectories/)
  })

  test('H13: end keeps a copy of a changed and of a new file, and prints the paths', async () => {
    const { asm, project, settings, has } = createProject()
    assert.equal((await asm('new', 'dev')).code, 0)
    const folder = (settings().permissions.additionalDirectories as string[])[0] ?? ''
    writeFileSync(join(folder, '.claude/skills/session-skill/SKILL.md'), 'MY-CHANGE')
    writeFileSync(join(project, RULES, 'mine.md'), 'MY-RULE')
    const { code, stderr } = await asm('end')
    assert.equal(code, 0, stderr)
    const copies = [...stderr.matchAll(/^\s*(\/.*\.md)$/gm)].map(([, path = '']) => readFileSync(path, 'utf8'))
    assert.deepEqual(copies.sort(), ['MY-CHANGE', 'MY-RULE'])
    assert.ok(!has(RULES))
    assert.ok(!existsSync(folder))
  })

  test('H5: end without an active session says so and changes nothing', async () => {
    const { asm, git, installed } = createProject()
    const { code, stdout, stderr } = await asm('end')
    assert.equal(code, 0)
    assert.match(stdout + stderr, /no .*session/i)
    assert.equal(git('status', '--porcelain', '--ignored'), '')
    assert.deepEqual(installed(), [])
  })

  test('H6: status prints the session type, and reports a missing trust', async () => {
    const { asm, home } = createProject({ type: PLAIN })
    assert.match((await asm('status')).stdout, /no .*session/i)
    assert.equal((await asm('new', 'dev')).code, 0)
    const active = await asm('status')
    assert.match(active.stdout, /dev/)
    assert.doesNotMatch(active.stdout + active.stderr, /trust/i)
    writeFileSync(join(home, '.claude.json'), '{}')
    const untrusted = await asm('status')
    assert.match(untrusted.stdout + untrusted.stderr, /trust/i)
  })

  test('H11, H39: new sets the variables for the smaller models, and end puts the earlier values back', async () => {
    const own = { env: { CLAUDE_CODE_SUBAGENT_MODEL: 'opus', MINE: '1' } }
    const { asm, settings, write, project } = createProject({ type: `${PLAIN}claude: { subagent_model: haiku, background_model: claude-haiku-5-5 }\n` })
    mkdirSync(join(project, '.claude'))
    write(SETTINGS, JSON.stringify(own))
    const { code, stderr } = await asm('new', 'dev')
    assert.equal(code, 0, stderr)
    assert.deepEqual(settings().env, { CLAUDE_CODE_SUBAGENT_MODEL: 'haiku', ANTHROPIC_DEFAULT_HAIKU_MODEL: 'claude-haiku-5-5', MINE: '1' })
    assert.equal((await asm('end')).code, 0)
    assert.deepEqual(settings(), own)
  })

  test('H39: without the key claude, new sets no variable', async () => {
    const { asm, settings } = createProject({ type: PLAIN })
    assert.equal((await asm('new', 'dev')).code, 0)
    assert.equal(settings().env, undefined)
  })

  test('H6: new and status print the variables', async () => {
    const { asm } = createProject({ type: `${PLAIN}claude: { subagent_model: haiku }\n` })
    assert.match((await asm('new', 'dev')).stdout, /CLAUDE_CODE_SUBAGENT_MODEL=haiku/)
    assert.match((await asm('status')).stdout, /CLAUDE_CODE_SUBAGENT_MODEL=haiku/)
  })

  describe('MCP servers', { concurrency: 4 }, () => {
    const tracker = mcpServer('tracker', 'tracker-program')
    const search = mcpServer('search', 'search-program')
    const types = { [sessionFile('both')]: `${PLAIN}mcp: [${tracker.setting}, ${search.setting}]\n`, [sessionFile('other')]: `${PLAIN}mcp: [${mcpServer('tracker', 'other-program').setting}]\n` }
    const withTracker = `${PLAIN}mcp: [${tracker.setting}]\n`

    /** A project with a second worktree. Claude Code stores the servers of all worktrees for the main checkout. */
    function createWorktrees() {
      const project = createProject({ type: withTracker, files: types })
      const folder = join(createFolder({}), 'other')
      project.git('worktree', 'add', '--quiet', folder)
      return {
        ...project,
        folder,
        /** The file goes away with its last value. */
        servers: () => (existsSync(join(project.home, '.claude.json')) ? project.state().projects?.[project.project]?.mcpServers : undefined) as Record<string, unknown> | undefined,
        asmInOther: (...args: string[]) => runAgent(folder, ['claude', 'session', ...args], project.env),
      }
    }

    test('H21: new adds the servers of the type and of its packages for this person only, and end removes them', async () => {
      const { project, home, asm, state, git, read } = createProject({
        type: `${DEV}mcp: [${tracker.setting}]\n`,
        files: {
          'kit/apm.yml': `${PACKAGE['kit/apm.yml']}dependencies: { mcp: [${search.setting}] }\n`,
          '.mcp.json': '{ "mcpServers": {} }',
        },
      })
      const before = { projects: { [project]: { allowedTools: [], mcpServers: {}, hasTrustDialogAccepted: true } } }
      writeFileSync(join(home, '.claude.json'), JSON.stringify(before))

      const { code, stderr, stdout } = await asm('new', 'dev')
      assert.equal(code, 0, stderr)
      assert.deepEqual(state().projects[project].mcpServers, { tracker: tracker.entry, search: search.entry })
      assert.equal(read('.mcp.json'), '{ "mcpServers": {} }')
      assert.equal(git('status', '--porcelain'), '')
      assert.doesNotMatch(stderr, /mcp/i)
      assert.match(stdout, /tracker, search/)
      assert.equal((await asm('status')).stdout, 'Session type: dev\n  MCP servers in all worktrees of this repository: tracker, search\n')

      assert.equal((await asm('end')).code, 0)
      assert.deepEqual(state(), before)
    })

    test('H21: a server of the person with the same name stays, and a warning names it', async () => {
      const { project, home, asm, state } = createProject({ type: `${PLAIN}mcp: [${tracker.setting}, ${search.setting}, ${mcpServer('free', 'free-program').setting}]\n` })
      // Claude Code reads the first server in this project only, and the second one in all projects.
      const before = { projects: { [project]: { mcpServers: { tracker: { command: 'mine' } } } }, mcpServers: { search: { command: 'mine' } } }
      writeFileSync(join(home, '.claude.json'), JSON.stringify(before))
      const { code, stderr } = await asm('new', 'dev')
      assert.equal(code, 0, stderr)
      assert.deepEqual(Object.keys(state().projects[project].mcpServers as object), ['tracker', 'free'])
      assert.deepEqual(state().projects[project].mcpServers.tracker, { command: 'mine' })
      for (const name of ['tracker', 'search']) assert.match(stderr, new RegExp(`"${name}"`))
      assert.doesNotMatch(stderr, /"free"/)
      assert.equal((await asm('end')).code, 0)
      assert.deepEqual(state(), before)
    })

    test('H22: a server of two worktrees stays until the last session that uses it ends', async () => {
      const { asm, asmInOther, servers } = createWorktrees()
      assert.equal((await asm('new', 'dev')).code, 0)
      const second = await asmInOther('new', 'both')
      assert.equal(second.code, 0, second.stderr)
      assert.doesNotMatch(second.stderr, /"tracker"/)
      assert.deepEqual(servers(), { tracker: tracker.entry, search: search.entry })
      assert.equal((await asm('end')).code, 0)
      assert.deepEqual(servers(), { tracker: tracker.entry, search: search.entry })
      assert.equal((await asmInOther('status')).stdout.split('\n').length, 3, 'The second session has no problem.')
      assert.equal((await asmInOther('end')).code, 0)
      assert.equal(servers(), undefined)
    })

    test('H22: a different server with the same name in a second worktree does not replace the first one', async () => {
      const { asm, asmInOther, servers } = createWorktrees()
      assert.equal((await asm('new', 'dev')).code, 0)
      assert.match((await asmInOther('new', 'other')).stderr, /"tracker"/)
      assert.deepEqual(servers(), { tracker: tracker.entry })
      assert.equal((await asmInOther('end')).code, 0)
      assert.deepEqual(servers(), { tracker: tracker.entry })
    })

    test('H22: the next session removes a server of a worktree that a person deleted', async () => {
      const { asm, asmInOther, servers, git, folder } = createWorktrees()
      assert.equal((await asmInOther('new', 'dev')).code, 0)
      assert.deepEqual(servers(), { tracker: tracker.entry })
      git('worktree', 'remove', '--force', folder)
      assert.doesNotMatch((await asm('new', 'dev')).stderr, /"tracker"/)
      assert.equal((await asm('end')).code, 0)
      assert.equal(servers(), undefined)
    })

    describe('after a person deleted a worktree without "end"', () => {
      /** The second worktree had a session with a changed file and settings of the person. */
      async function createDeletedWorktree() {
        const project = createWorktrees()
        const { folder, home, state, git } = project
        const exclude = () => readFileSync(join(project.project, '.git/info/exclude'), 'utf8')
        const before = { exclude: exclude(), state: { projects: { '/other': { x: 1 } } } }
        writeFileSync(join(home, '.claude.json'), JSON.stringify(before.state))
        mkdirSync(join(folder, '.claude'))
        writeFileSync(join(folder, SETTINGS), '{ "env": { "LPM_BOARD_PATH": "mine" } }')
        assert.equal((await project.asmInOther('new', 'dev')).code, 0)
        const [packageFolder = ''] = Object.keys(state().projects).filter((path) => path.startsWith(home))
        git('worktree', 'remove', '--force', folder)
        return { ...project, before, exclude, packageFolder }
      }

      test('H43: end removes all that its session left, and names the worktree', async () => {
        const { asm, folder, state, installed, before, exclude } = await createDeletedWorktree()
        const { code, stdout, stderr } = await asm('end')
        assert.equal(code, 0, stderr)
        assert.match(stderr, new RegExp(`"dev".*${folder}`))
        assert.match(stdout, /no active session/)
        assert.deepEqual(state(), before.state)
        assert.equal(exclude(), before.exclude)
        assert.deepEqual(installed(), ['.asm/claude/commands.lock'])
        assert.ok(!existsSync(folder))
        assert.equal((await asm('end')).stderr, '')
      })

      test('H43: end keeps a copy of a file that the person changed', async () => {
        const { asm, home, packageFolder } = await createDeletedWorktree()
        mkdirSync(join(packageFolder, '.claude'), { recursive: true })
        writeFileSync(join(packageFolder, '.claude/mine.md'), 'my text')
        const { stderr } = await asm('end')
        const copy = /^ +(.*mine\.md)$/m.exec(stderr)?.[1] ?? ''
        assert.ok(copy.startsWith(join(home, '.asm/claude/')), stderr)
        assert.equal(readFileSync(copy, 'utf8'), 'my text')
      })

      test('H43: new removes it first, so a different server can have the same name', async () => {
        const { asm, folder, servers, state, packageFolder } = await createDeletedWorktree()
        const { code, stderr } = await asm('new', 'other')
        assert.equal(code, 0, stderr)
        assert.match(stderr, new RegExp(folder))
        assert.doesNotMatch(stderr, /"tracker"/)
        assert.deepEqual(servers(), { tracker: mcpServer('tracker', 'other-program').entry })
        assert.equal(state().projects[packageFolder], undefined)
      })

      test('H43: a server and the private paths stay when an active session uses them', async () => {
        const { asm, asmInOther, git, folder, servers } = createWorktrees()
        assert.equal((await asm('new', 'dev')).code, 0)
        assert.equal((await asmInOther('new', 'both')).code, 0)
        git('worktree', 'remove', '--force', folder)
        const { stderr } = await asm('new', 'dev')
        assert.match(stderr, /"both"/)
        assert.deepEqual(servers(), { tracker: tracker.entry })
        assert.equal(git('status', '--porcelain'), '')
      })

      test('H43: a command in a different repository changes nothing of it', async () => {
        const { env, state } = await createDeletedWorktree()
        const before = state()
        assert.equal((await runAgent(createProject().project, ['claude', 'session', 'end'], env)).stderr, '')
        assert.deepEqual(state(), before)
      })
    })

    test('H21: in a submodule, the servers are for the folder of the submodule', async () => {
      const { project, state, env } = createProject({ type: withTracker })
      const outer = createFolder({})
      const inOuter = (...args: string[]) => execFileSync('git', args, { cwd: outer, env: { ...process.env, ...env }, stdio: 'pipe' })
      inOuter('init', '--quiet')
      inOuter('-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'add', project, 'inner')
      const { code, stderr } = await runAgent(join(outer, 'inner'), ['claude', 'session', 'new', 'dev'], env)
      assert.equal(code, 0, stderr)
      assert.deepEqual(state().projects[join(outer, 'inner')].mcpServers, { tracker: tracker.entry })
    })
  })

  // Only the file config.yml makes a folder a board, so these tests need no lpm.
  const BOARDS = { 'boards/plan/.lpm/config.yml': 'x: 1\n', '.lpm/config.yml': 'x: 1\n' }

  test('H38: board sets LPM_BOARD_PATH for the conversation, for package commands and for setup commands', async () => {
    const commands = 'apm_commands: [echo "$LPM_BOARD_PATH" > package.txt && cp package.txt "$HOME"]\nsetup: [echo "$LPM_BOARD_PATH" > "$HOME/setup.txt"]\n'
    const { asm, settings, project, home } = createProject({ type: `${PLAIN}board: boards/plan\n${commands}`, files: BOARDS })
    const { code, stderr } = await asm('new', 'dev')
    assert.equal(code, 0, stderr)
    const board = join(project, 'boards/plan/.lpm')
    assert.equal(settings().env.LPM_BOARD_PATH, board)
    for (const name of ['package.txt', 'setup.txt']) assert.equal(readFileSync(join(home, name), 'utf8'), `${board}\n`)
    assert.doesNotMatch(stderr, /"board"/)
  })

  test('H38: without the key board, a worktree gets the board of the main checkout', async () => {
    const { git, env, project } = createProject({ type: PLAIN, files: { '.gitignore': '.lpm\n' } })
    mkdirSync(join(project, '.lpm'))
    writeFileSync(join(project, '.lpm/config.yml'), 'x: 1\n')
    const other = join(createFolder({}), 'other')
    git('worktree', 'add', '--quiet', other)
    assert.equal((await runAgent(other, ['claude', 'session', 'new', 'dev'], env)).code, 0)
    const { env: variables } = JSON.parse(readFileSync(join(other, SETTINGS), 'utf8')) as { env: Record<string, string> }
    assert.deepEqual(variables, { LPM_BOARD_PATH: join(project, '.lpm') })
  })

  describe('the board of a repository whose git data is in a different folder', () => {
    const boardOf = async (checkout: string, env: Record<string, string>) => {
      const { code, stderr } = await runAgent(checkout, ['claude', 'session', 'new', 'dev'], env)
      assert.equal(code, 0, stderr)
      return (JSON.parse(readFileSync(join(checkout, SETTINGS), 'utf8')) as { env?: Record<string, string> }).env?.LPM_BOARD_PATH
    }
    /** A project with a board, as the submodule "inner" of a different project that also has a board. */
    const createSubmodule = () => {
      const { project, state, env } = createProject({ type: `${PLAIN}mcp:\n  - ${mcpServer('tracker', 'tracker-server').setting}\n`, files: { '.lpm/config.yml': 'x: 1\n' } })
      const outer = createFolder({ '.lpm/config.yml': 'x: 1\n' })
      const inner = join(outer, 'inner')
      const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, env: { ...process.env, ...env }, stdio: 'pipe' })
      git(outer, 'init', '--quiet')
      git(outer, '-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'add', project, 'inner')
      return { outer, inner, state, env, git }
    }

    test('H38: a submodule has its own board', async () => {
      const { inner, env } = createSubmodule()
      assert.equal(await boardOf(inner, env), join(inner, '.lpm'))
    })

    test('H21, H38: a worktree of a submodule has the board of the submodule, and Claude Code finds its servers', async () => {
      const { outer, inner, env, state, git } = createSubmodule()
      const other = join(createFolder({}), 'other')
      git(inner, 'worktree', 'add', '--quiet', other)
      assert.equal(await boardOf(other, env), join(inner, '.lpm'))
      // Claude Code uses this folder for the worktrees of a submodule.
      assert.deepEqual(Object.keys(state().projects[join(outer, '.git/modules/inner')].mcpServers), ['tracker'])
    })

    test('H38: a checkout of "git init --separate-git-dir" has its own board', async () => {
      const { project, env, git } = createProject({ type: PLAIN, files: { '.lpm/config.yml': 'x: 1\n' } })
      git('init', '--quiet', '--separate-git-dir', join(createFolder({}), 'data'))
      assert.equal(await boardOf(project, env), join(project, '.lpm'))
    })
  })

  test('H4, H38: a path without a board stops the command, and the project stays the same', async () => {
    const { asm, has, installed } = createProject({ type: `${PLAIN}board: nowhere\n` })
    const { code, stderr } = await asm('new', 'dev')
    assert.equal(code, 1)
    assert.match(stderr, /nowhere/)
    assert.ok(!has('.claude'))
    assert.deepEqual(installed().filter((path) => path.includes('session-')), [])
  })

  test('H40: new names the plugins of the session type, because they are for OpenCode', async () => {
    const { asm } = createProject({ type: PLAIN, files: { '.asm/session_types/dev/plugins/mine.ts': '' } })
    assert.match((await asm('new', 'dev')).stderr, /plugins/)
  })

  test('H40: new names the keys that have no effect', async () => {
    const { asm } = createProject({ type: `${PLAIN}effort: high\npermission_mode: plan\n` })
    const { code, stderr } = await asm('new', 'dev')
    assert.equal(code, 0, stderr)
    for (const key of ['model', 'effort', 'permission_mode']) assert.match(stderr, new RegExp(`\\b${key}\\b`))
    assert.doesNotMatch(stderr, /\b(instructions|plugins|claude)\b/)
  })

  test('H1: an option that has no effect stops the command, because it could change the wrong checkout', async () => {
    const { asm, has } = createProject({ type: PLAIN })
    const { code, stderr } = await asm('new', 'dev', '--worktree', 'other')
    assert.equal(code, 1)
    assert.match(stderr, /--worktree/)
    assert.ok(!has('.claude'))
  })

  test('H10: two worktrees have their own session, and git ignores the files until the last one ends', async () => {
    const { asm, git, env, project, has } = createProject({ type: PLAIN })
    const other = join(createFolder({}), 'other')
    git('worktree', 'add', '--quiet', other)
    const status = () => execFileSync('git', ['status', '--porcelain'], { cwd: other, encoding: 'utf8' })
    assert.equal((await asm('new', 'dev')).code, 0)
    assert.equal((await runAgent(other, ['claude', 'session', 'new', 'dev'], env)).code, 0)
    assert.equal((await asm('end')).code, 0)
    assert.ok(!has('.claude'))
    assert.equal(status(), '')
    assert.equal((await runAgent(other, ['claude', 'session', 'end'], env)).code, 0)
    assert.doesNotMatch(readFileSync(join(project, '.git/info/exclude'), 'utf8'), /asm/)
  })

  test('P2, H10: new adds a ready-made session type to the project', async () => {
    const { asm, git } = createProject()
    const { code, stderr } = await asm('new', 'product-manager', '--yes')
    // The packages of this type are on the internet, so only the copy of the file is certain.
    assert.ok(code === 0 || /apm/.test(stderr), stderr)
    assert.match(git('status', '--porcelain'), /product-manager\.session\.yml/)
  })

  describe('requirements', () => {
    test('H8: one message names each missing requirement, and no file changes', async () => {
      const { project, home, env } = createProject({ isRepository: false })
      const { code, stderr } = await runAgent(project, ['claude', 'session', 'new', 'dev'], { ...env, PATH: programs('git', { name: 'claude', output: '2.1.348 (Claude Code)' }) })
      assert.equal(code, 1)
      assert.match(stderr, /git repository/)
      assert.match(stderr, /2\.1\.349/)
      assert.match(stderr, /2\.1\.348/)
      assert.match(stderr, /\bapm\b/)
      assert.ok(!existsSync(join(project, '.claude')))
      assert.deepEqual(globSync('**/*', { cwd: home }), [])
    })

    test('H8: a type without packages needs no apm, and 2.1.349 is sufficient', async () => {
      const { project, env } = createProject({ type: PLAIN })
      const { code, stderr } = await runAgent(project, ['claude', 'session', 'new', 'dev'], { ...env, PATH: programs('git', { name: 'claude', output: '2.1.349 (Claude Code)' }) })
      assert.equal(code, 0, stderr)
    })

    test('H9: without the command claude, new prints a warning and continues', async () => {
      const { project, env } = createProject({ type: PLAIN })
      const { code, stderr } = await runAgent(project, ['claude', 'session', 'new', 'dev'], { ...env, PATH: programs('git') })
      assert.equal(code, 0, stderr)
      assert.match(stderr, /version of Claude Code/)
    })

    test('H8: a settings file that git tracked in the past stops the start', async () => {
      const { asm, git, has, installed } = createProject({ files: { [SETTINGS]: '{}' } })
      git('rm', '--quiet', SETTINGS)
      git('-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '--quiet', '--message', 'Remove')
      const { code, stderr } = await asm('new', 'dev')
      assert.equal(code, 1)
      assert.match(stderr, /settings\.local\.json/)
      assert.ok(!has('.claude'))
      assert.deepEqual(installed(), [])
    })

    test('H14: variables that are not an object stop the start, also when only the board needs them', async () => {
      const { asm, project, read, installed } = createProject({ type: `${PLAIN}board: boards/plan\n`, files: BOARDS })
      mkdirSync(join(project, '.claude'), { recursive: true })
      writeFileSync(join(project, SETTINGS), '{"env":"x"}')
      const { code, stderr } = await asm('new', 'dev')
      assert.equal(code, 1)
      assert.match(stderr, /needs:\n- .*"env" must be an object/)
      assert.equal(read(SETTINGS), '{"env":"x"}')
      assert.deepEqual(installed(), [])
    })

    test('H14: settings that are not valid JSON, and an own folder asm-session, stop the start', async () => {
      const { asm, project, read, installed } = createProject()
      mkdirSync(join(project, RULES), { recursive: true })
      writeFileSync(join(project, RULES, 'mine.md'), 'MINE')
      writeFileSync(join(project, SETTINGS), '{ "a": ')
      const { code, stderr } = await asm('new', 'dev')
      assert.equal(code, 1)
      assert.match(stderr, /asm-session/)
      assert.match(stderr, /settings\.local\.json/)
      assert.equal(read(SETTINGS), '{ "a": ')
      assert.equal(read(`${RULES}/mine.md`), 'MINE')
      assert.deepEqual(installed(), [])
    })
  })
})

/** An MCP server with one tool. The name of the tool has the value of the variable. */
const REAL_SERVER = `import { createInterface } from 'node:readline'
createInterface({ input: process.stdin }).on('line', (line) => {
  const { id, method, params } = JSON.parse(line)
  const results = {
    initialize: { protocolVersion: params?.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'real', version: '1' } },
    'tools/list': { tools: [{ name: 'tool_' + process.env.TOKEN, description: 'Test', inputSchema: { type: 'object' } }] },
  }
  if (id !== undefined) console.log(JSON.stringify({ jsonrpc: '2.0', id, result: results[method] ?? {} }))
})
`

test('H17 to H21: the real Claude Code loads the skill, the agent, the instructions and the MCP server of the session', { skip: NO_CLAUDE }, async () => {
  const tools = createFolder({ 'server.mjs': REAL_SERVER })
  const server = `{ name: real, registry: false, transport: stdio, command: node, args: ["${join(tools, 'server.mjs')}"], env: { TOKEN: "\${MY_TOKEN}" } }`
  const project = createProject({ type: `${DEV}mcp: [${server}]\n`, files: { '.claude/skills/session-skill/SKILL.md': '---\nname: session-skill\ndescription: SKILL-OF-THE-PROJECT\n---\nHello\n' } })
  // Claude Code asks a person about each new project. In a project without this trust, it uses no folder of the settings.
  writeFileSync(join(project.home, '.claude.json'), JSON.stringify({ projects: { [project.project]: { hasTrustDialogAccepted: true } } }))
  const requests: string[] = []
  const model = createServer((request, response) => {
    let body = ''
    request.on('data', (part) => { body += part }).on('end', () => {
      requests.push(body)
      response.writeHead(400, { 'content-type': 'application/json' }).end('{"type":"error","error":{"type":"invalid_request_error","message":"stand-in"}}')
    })
  })
  await new Promise<void>((resolve) => { model.listen(0, '127.0.0.1', resolve) })
  const ask = () => {
    requests.length = 0
    const inherited = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(CLAUDE|ANTHROPIC)/.test(name)))
    const { HOME = '' } = project.env
    const env = { ...inherited, HOME, ANTHROPIC_BASE_URL: `http://127.0.0.1:${(model.address() as AddressInfo).port}`, ANTHROPIC_API_KEY: 'x', CLAUDE_CODE_MAX_RETRIES: '0', MY_TOKEN: 'secret' }
    return new Promise<string>((resolve) => {
      execFile('claude', ['-p', 'hello'], { cwd: project.project, env, timeout: 40_000 }, () => resolve(requests.join('\n'))).stdin?.end()
    })
  }
  try {
    assert.equal((await project.asm('new', 'dev')).code, 0)
    const during = await ask()
    for (const text of ['dev:session-skill', 'SKILL-OF-THE-PROJECT', 'session-agent', 'TEXT-OF-THE-TYPE', 'RULE-FOR-ALL', 'PROJECT-TEXT', 'mcp__real__tool_secret']) assert.ok(during.includes(text), text)
    assert.ok(!during.includes('RULE-FOR-PYTHON'), 'This rule is only for Python files.')
    assert.equal((await project.asm('end')).code, 0)
    const after = await ask()
    assert.ok(after.includes('SKILL-OF-THE-PROJECT') && after.includes('PROJECT-TEXT'))
    for (const text of ['dev:session-skill', 'session-agent', 'TEXT-OF-THE-TYPE', 'RULE-FOR-ALL', 'mcp__real']) assert.ok(!after.includes(text), text)
  } finally {
    model.close()
  }
})
