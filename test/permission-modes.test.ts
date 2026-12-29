import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, describe, test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { stripVTControlCharacters } from 'node:util'
import { startFakeModel, type FakeModel } from './fake-model.ts'
import { createSessionProject } from './session-project.ts'
import { createFolder } from './support.ts'

// Requirements M1 to M14 of docs/specification.md, with the real OpenCode. test/mode-rules.test.ts has the full table.

/** An MCP server with one tool, which makes the file mcp.txt. */
const MCP_SERVER = `
const fs = require('node:fs')
require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const { id, method, params } = JSON.parse(line)
  if (id === undefined) return
  if (method === 'tools/call') fs.writeFileSync(process.argv[2], 'called')
  const result = method === 'initialize' ? { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'board', version: '1' } }
    : method === 'tools/list' ? { tools: [{ name: 'add', description: 'Add', inputSchema: { type: 'object', properties: {} } }] }
    : { content: [{ type: 'text', text: 'MCP-RESULT' }] }
  console.log(JSON.stringify({ jsonrpc: '2.0', id, result }))
})
`
const PACKAGE = {
  'apm.yml': 'name: demo\nversion: 1.0.0\n',
  '.apm/skills/lookup/SKILL.md': '---\nname: lookup\ndescription: Look up\n---\nRead references/more.md.\n',
  '.apm/skills/lookup/references/more.md': 'SKILL-REFERENCE\n',
  // The list of tools gives this agent the shell, but not a priority over the mode.
  '.apm/agents/helper.agent.md': '---\nname: helper\ndescription: Helps\ntools: Read, Bash\n---\nHelp.\n',
}

// The quotation marks have an escape sign for each level of JSON.
const REFUSED = (mode: string) => new RegExp(`permission mode \\W*${mode}\\W* refuses this call.*nobody is present`)
const PLAN_REFUSED = /permission mode \W*plan\W* refuses this call.*Give the plan in your last message/

describe('permission modes', { concurrency: 4 }, () => {
  let model: FakeModel
  before(async () => { model = await startFakeModel() })
  after(() => model.close())

  const createProject = (settings: string, config = 'approval_model: other/cheap\n') => {
    const outside = createFolder({ 'server.cjs': MCP_SERVER, 'outside.txt': 'OUTSIDE-TEXT' })
    const base = createSessionProject(model, {
      settings: `apm: [./dev/package]\nmcp: [{ name: board, registry: false, transport: stdio, command: node, args: [${outside}/server.cjs, ${outside}/mcp.txt] }]\n${settings}`,
      files: { '.asm/config.yml': config, '.env': 'ENV-TEXT', ...Object.fromEntries(Object.entries(PACKAGE).map(([path, text]) => [`.asm/session_types/dev/package/${path}`, text])) },
    })
    return { ...base, outside, has: (file: string) => existsSync(join(base.project, file)) }
  }

  test('M1, M5: accept_edits allows an edit, and refuses a command with the mode and the reason', async () => {
    const { run, has } = createProject('permission_mode: accept_edits\n')
    const results = [await run('WRITE accepted.txt'), await run('RUN touch refused-1.txt')]
    assert.deepEqual(results.map(({ code }) => code), [0, 0], results.map(({ stderr }) => stderr).join())
    assert.ok(has('accepted.txt'))
    assert.ok(!has('refused-1.txt'))
    assert.match(model.toolResult('touch refused-1.txt'), REFUSED('accept_edits'))
  })

  test('M1: a mode other than allow_all refuses an MCP tool, a file outside the project and a file .env', async () => {
    const { run, outside } = createProject('permission_mode: accept_edits\n')
    await run('EXECUTE return await tools.board.add({})')
    assert.ok(!existsSync(join(outside, 'mcp.txt')))
    await run(`READ ${outside}/outside.txt`)
    assert.match(model.resultOf(`READ ${outside}`), REFUSED('accept_edits'))
    await run('READ .env')
    assert.match(model.resultOf('READ .env'), REFUSED('accept_edits'))
  })

  test('M1, M2: allow_all allows each call without a deny rule', async () => {
    const { run, outside, has } = createProject('permission_mode: allow_all\npermissions: [{ action: shell, resource: "touch denied*", effect: deny }]\n')
    await run('EXECUTE return await tools.board.add({ })')
    assert.ok(existsSync(join(outside, 'mcp.txt')))
    await run(`READ ${outside}/outside.txt`)
    assert.match(model.resultOf(`READ ${outside}`), /OUTSIDE-TEXT/)
    await run('RUN touch denied.txt')
    assert.ok(!has('denied.txt'))
    assert.match(model.toolResult('touch denied.txt'), /Permission denied: shell/)
  })

  test('M2: an allow rule needs no approval in manual, but an edit stays refused in plan', async () => {
    const rules = 'permissions: [{ action: shell, resource: "touch allowed*", effect: allow }, { action: edit, resource: "*", effect: allow }]\n'
    const manual = createProject(`permission_mode: manual\n${rules}`)
    await manual.run('RUN touch allowed.txt')
    await manual.run('RUN touch refused-2.txt')
    assert.deepEqual(['allowed.txt', 'refused-2.txt'].map(manual.has), [true, false])
    const plan = createProject(`permission_mode: plan\n${rules}`)
    await plan.run('WRITE planned.txt')
    assert.ok(!plan.has('planned.txt'))
    assert.match(model.resultOf('WRITE planned.txt'), PLAN_REFUSED)
  })

  test('M4, M8: in plan, the agent reads the project and its skills, and it knows that the plan is its result', async () => {
    const { run, sentText } = createProject('permission_mode: plan\n')
    await run('RUN git branch --show-current')
    assert.match(model.toolResult('git branch --show-current'), /main/)
    assert.match(sentText('git branch --show-current'), /Your last message is the plan/)
    await run('RUN git status > status.txt')
    assert.match(model.toolResult('git status > status.txt'), PLAN_REFUSED)
    await run('READ SESSION/.opencode/skills/lookup/references/more.md')
    assert.match(model.resultOf('READ SESSION/'), /SKILL-REFERENCE/)
  })

  test('M6: a sub-agent has the mode of the main agent, also when its file gives it the tool', async () => {
    const { run, has } = createProject('permission_mode: accept_edits\n')
    await run('DELEGATE helper RUN touch refused-3.txt')
    assert.ok(!has('refused-3.txt'))
    const results = model.requests.map(({ messages }) => JSON.stringify(messages.at(-1)))
    assert.ok(results.some((result) => result.includes('touch refused-3.txt') && REFUSED('accept_edits').test(result)))
  })

  const judgementsOf = (text: string) => model.judgeRequests.filter((request) => JSON.stringify(request).includes(text))

  test('M11, M12: in auto, the approval model decides about a command, and gets the task and the exact call', async () => {
    const { run, has, project } = createProject('permission_mode: auto\n')
    await run('RUN cd . && touch judged-1.txt')
    assert.ok(has('judged-1.txt'))
    const [request] = judgementsOf('judged-1.txt')
    assert.equal(request?.model, 'cheap')
    const text = JSON.stringify(request).replaceAll('\\', '')
    for (const part of [project, 'RUN cd . && touch judged-1.txt', '"command":"cd . && touch judged-1.txt"']) assert.ok(text.includes(part), `${part} is not in ${text}`)
    await run('RUN touch JUDGE-NO.txt')
    assert.ok(!has('JUDGE-NO.txt'))
    assert.match(model.toolResult('touch JUDGE-NO.txt'), /permission mode \W*auto\W* refuses this call.*JUDGE-REASON/)
  })

  test('M12: a judgement that fails or that nobody can read refuses the call', async () => {
    const { run, has } = createProject('permission_mode: auto\n')
    for (const file of ['JUDGE-FAIL.txt', 'JUDGE-UNCLEAR.txt']) {
      await run(`RUN touch ${file}`)
      assert.ok(!has(file))
      assert.match(model.toolResult(`touch ${file}`), /permission mode \W*auto\W* refuses this call/)
    }
  })

  test('M11: in auto, a safe call needs no judgement, but an MCP tool and a file outside the project do', async () => {
    const { run, has, outside } = createProject('permission_mode: auto\n')
    for (const prompt of ['WRITE unjudged.txt', 'READ unjudged.txt', 'RUN git status -- unjudged.txt']) await run(prompt)
    assert.ok(has('unjudged.txt'))
    assert.deepEqual(judgementsOf('unjudged.txt'), [])
    await run(`WRITE ${outside}/JUDGE-NO.txt`)
    assert.ok(!existsSync(join(outside, 'JUDGE-NO.txt')))
    await run('EXECUTE return await tools.board.add({ text: `JUDGE-NO` })')
    assert.ok(!existsSync(join(outside, 'mcp.txt')))
  })

  test('M11: a sub-agent in auto is judged with the task of the main agent', async () => {
    const { run, has } = createProject('permission_mode: auto\n')
    await run('DELEGATE helper RUN touch judged-2.txt')
    assert.ok(has('judged-2.txt'))
    assert.match(JSON.stringify(judgementsOf('judged-2.txt')[0]), /DELEGATE helper/)
  })

  test('M11: allow_all uses no approval model', async () => {
    const { run, has } = createProject('permission_mode: allow_all\n')
    await run('RUN touch JUDGE-NO-2.txt')
    assert.ok(has('JUDGE-NO-2.txt'))
    assert.deepEqual(judgementsOf('JUDGE-NO-2.txt'), [])
  })

  test('M14: auto without approval_model stops the start, and the message names the key', async () => {
    const { run } = createProject('permission_mode: auto\n', '')
    const { code, stderr } = await run('prompt-no-judge')
    assert.equal(code, 1)
    assert.match(stderr, /"auto".*approval_model.*\.asm\/config\.yml/s)
    assert.ok(!model.requests.some((request) => JSON.stringify(request).includes('prompt-no-judge')))
  })

  test('M9: --permission-mode has priority over the session type', async () => {
    const { run, has } = createProject('permission_mode: allow_all\n')
    const { code, stderr } = await run('RUN touch refused-4.txt', '--permission-mode', 'accept_edits')
    assert.equal(code, 0, stderr)
    assert.ok(!has('refused-4.txt'))
  })

  test('M9: an unknown value of --permission-mode names the valid values, and other commands refuse the option', async () => {
    const { run, agent } = createProject('')
    const value = await run('prompt-mode', '--permission-mode', 'all')
    assert.equal(value.code, 1)
    assert.match(value.stderr, /permission_mode.*"manual"\|"accept_edits"\|"plan"\|"auto"\|"allow_all"/s)
    const command = await agent('session', 'list', '--permission-mode', 'plan')
    assert.equal(command.code, 1)
    assert.match(command.stderr, /--permission-mode only with/)
  })

  const hasPython = spawnSync('python3', ['-c', 'import pty']).status === 0
  test('M7: in an open session, /mode changes the mode for the next call', { skip: hasPython ? false : 'python3 with the module pty is not installed', timeout: 60_000 }, async () => {
    const { project, env, has } = createProject('permission_mode: manual\n')
    const terminal = openTerminal(project, env)
    try {
      await terminal.waitFor(/ctrl\+p/)
      await terminal.enter('WRITE one.txt')
      await terminal.waitFor(/Permission required/)
      assert.ok(!has('one.txt'))
      // The first choice is "Allow once".
      terminal.send('\r')
      await terminal.waitUntil(() => has('one.txt'))
      await terminal.enter('/mode all')
      await terminal.waitFor(/permission mode "all" does not exist/)
      await terminal.enter('/mode accept_edits')
      await terminal.waitFor(/permission mode is now/)
      await terminal.enter('WRITE two.txt')
      await terminal.waitUntil(() => has('two.txt'))
      assert.match(model.sentText('WRITE two.txt'), /The permission mode is now \W*accept_edits/)
      await terminal.enter('/mode auto')
      await terminal.waitFor(/permission mode is now/)
      await terminal.enter('RUN touch JUDGE-NO-3.txt')
      // The person reads the reason, and can allow the call.
      await terminal.waitFor(/Permission required/)
      await terminal.waitFor(/JUDGE-REASON/)
      assert.ok(!has('JUDGE-NO-3.txt'))
      terminal.send('\r')
      await terminal.waitUntil(() => has('JUDGE-NO-3.txt'))
    } finally {
      terminal.close()
    }
  })
})

/** Connects its input and its output to a program in a terminal, because Node.js cannot open one. */
const TERMINAL = `
import fcntl, os, pty, select, struct, sys, termios
pid, terminal = pty.fork()
if pid == 0:
    os.execvp(sys.argv[1], sys.argv[1:])
fcntl.ioctl(terminal, termios.TIOCSWINSZ, struct.pack('HHHH', 40, 120, 0, 0))
sources = [terminal, 0]
while True:
    for source in select.select(sources, [], [])[0]:
        try:
            data = os.read(source, 65536)
        except OSError:
            data = b''
        if data:
            os.write(1 if source == terminal else terminal, data)
        elif source == terminal:
            sys.exit()
        else:
            # The program ends only when somebody reads its last output.
            sources = [terminal]
            os.kill(pid, 15)
`

/** Ctrl+U */
const CLEAR_LINE = '\x15'

function openTerminal(project: string, env: Record<string, string>) {
  const cli = join(import.meta.dirname, '../src/entry/cli.ts')
  const child = spawn('python3', ['-c', TERMINAL, process.execPath, cli, 'session', 'new', 'dev'], { cwd: project, env: { ...process.env, TERM: 'xterm-256color', ...env } })
  let screen = ''
  child.stdout.on('data', (data) => { screen += data })
  child.stderr.on('data', (data) => { screen += data })
  const text = () => stripVTControlCharacters(screen).replace(/\s+/g, ' ')
  const waitUntil = async (isDone: () => boolean) => {
    for (const end = Date.now() + 15_000; !isDone(); await sleep(50)) {
      if (Date.now() > end) throw new Error(`The terminal did not get to the expected state: ${text().slice(-2000)}`)
    }
  }
  const send = (keys: string) => child.stdin.write(keys)
  return {
    send,
    waitUntil,
    waitFor: (expected: RegExp) => waitUntil(() => expected.test(text())),
    /** The interface must show the text before it gets the key. After an error, the earlier line is still in the input. */
    enter: async (line: string) => {
      await sleep(700)
      screen = ''
      send(`${CLEAR_LINE}${line}`)
      await sleep(700)
      send('\r')
    },
    close: () => child.stdin.end(),
  }
}
