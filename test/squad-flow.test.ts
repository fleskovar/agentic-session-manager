import assert from 'node:assert/strict'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { appendFileSync, cpSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, describe, test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { parse, stringify } from 'yaml'
import { startFakeModel, type FakeModel } from './fake-model.ts'
import { NO_LPM, runLpm } from './lpm-board.ts'
import { createSessionProject } from './session-project.ts'
import { createFolder, sessionFile } from './support.ts'

// Requirement B12 of docs/specification.md: a full squad works on a board of "asm lpm init". The programs git, lpm, cdec
// and pmt are real. A scripted model takes the place of the agents: each ticket names the shell script that does its work.

const CLI = join(import.meta.dirname, '../src/entry/cli.ts')
const TEMPLATES = join(import.meta.dirname, '../templates')
const SESSION_TYPES = ['developer', 'senior-developer', 'bug-fixer', 'technical-product-manager', 'supervisor']
const MISSING = NO_LPM || ['cdec', 'pmt'].filter((program) => spawnSync(program, ['--help']).status !== 0).map((program) => `${program} is not in the PATH`).join(', ')
type Issue = { id: string; type: string; title: string; status: string; flag?: string | null }

/** The whole flow has 13 tickets and 3 reviews of a feature. */
const TIME_LIMIT = 240_000

const CONDITIONS: Record<string, string[]> = {
  design: ['proposal-changed', 'source-unchanged'],
  scaffold: ['plan-locked', 'architecture', 'tests-pass'],
  test: ['tests-changed', 'source-unchanged', 'tests-fail', 'product'],
  implementation: ['source-changed', 'tests-unchanged', 'tests-pass', 'architecture'],
  refactor: ['tests-unchanged', 'tests-pass', 'architecture'],
  bug: ['tests-changed', 'tests-pass', 'architecture', 'product'],
  documentation: ['documents-changed', 'source-unchanged', 'product'],
  feature: ['tests-pass', 'architecture', 'product'],
}

/** Writes the class Refund into a copy of the model of the code, and proposes it. */
const propose = (method: string) => `
cdec parse src --lang python --out refunds.json > /dev/null
python3 -I - <<'P'
import copy, json
model = json.load(open('refunds.json'))
classes = model['packages'][0]['classes']
refund = copy.deepcopy(classes[0])
refund.update(name='Refund', qualified_name='shop.Refund', location=None)
refund['operations'][0]['name'] = '${method}'
classes.append(refund)
model.pop('info', None)
json.dump(model, open('refunds.json', 'w'))
P
cdec propose refunds.json --no-browser
rm -f refunds.json
`

/** The work of each ticket, by its title. NEW creates a ticket with its conditions and prints its id. The assignee comes last, because an agent can then take the ticket. */
const SCRIPTS: Record<string, string> = {
  'Design Refunds': propose('pay'),
  'Approve the design of Refunds': `
feature=$(ticket 'Refunds'); scaffold=$(ticket 'Build the classes of Refunds without logic')
design=$(NEW design 'Design Refunds again' "$feature")
review=$(NEW review 'Approve the second design of Refunds' "$feature")
lpm link "$review" --depends-on "$design"
lpm link "$scaffold" --depends-on "$review"
lpm move "$design" --status ready --assignee 'Senior Developer'; lpm move "$review" --status ready --assignee supervisor
lpm set "$ASM_TICKET" --set decision=rejected
`,
  'Design Refunds again': propose('amount'),
  'Approve the second design of Refunds': 'lpm set "$ASM_TICKET" --set decision=approved',
  'Build the classes of Refunds without logic': `
cdec plan lock refunds.json --no-hook
printf '\\n\\nclass Refund:\\n    def amount(self) -> int:\\n        raise NotImplementedError\\n' >> src/shop/cart.py
`,
  'Write the failing tests of Refunds': `
printf 'import unittest\\nfrom shop.cart import Refund\\n\\n\\nclass RefundTest(unittest.TestCase):\\n    def test_amount(self):\\n        self.assertEqual(Refund().amount(), 5)\\n' > tests/test_refund.py
pmt test new refund-amount --test 'tests/test_refund.py#RefundTest.test_amount' --proves refunds/FR-001
document=$(find docs -name 'refund-amount*'); sed -e 's/<!--.*-->/The rule says that a refund is 5./' "$document" > "$document.new"; mv "$document.new" "$document"
pmt test accept refund-amount
`,
  'Implement Refunds': `
sed -e 's/raise NotImplementedError/return 5/' src/shop/cart.py > cart.new; mv cart.new src/shop/cart.py
pmt link refunds src/shop/cart.py
`,
  'Document and release Refunds': 'pmt feature release refunds',
  // The feature: the first review asks for a correction, and the second one approves.
  Refunds: `
if [ -z "$(ticket 'Explain the class Refund')" ]; then
  correction=$(NEW refactor 'Explain the class Refund' "$ASM_TICKET")
  lpm move "$correction" --status ready --assignee Developer
fi
`,
  'Explain the class Refund': `sed -e 's/^class Refund:/class Refund:  # money that goes back/' src/shop/cart.py > cart.new; mv cart.new src/shop/cart.py`,
  'Correct Wrong total': `
printf 'import unittest\\nfrom shop.cart import Cart\\n\\n\\nclass TotalTest(unittest.TestCase):\\n    def test_total(self):\\n        self.assertEqual(Cart().total(), 1)\\n' > tests/test_total.py
sed -e 's/return 0/return 1/' src/shop/cart.py > cart.new; mv cart.new src/shop/cart.py
pmt test new empty-total --test 'tests/test_total.py#TotalTest.test_total' --proves wrong-total
document=docs/product/tests/empty-total.test.md; sed -e 's/<!--.*-->/The rule says that a total is 1./' "$document" > "$document.new"; mv "$document.new" "$document"
pmt test accept empty-total
`,
  'Document and release Wrong total': `printf '\\nThe total of an empty cart was 0.\\n' >> docs/product/bugs/wrong-total.bug.md`,
  'Wrong total': 'true',
}

describe('a squad on a board of "asm lpm init"', { skip: MISSING || false }, () => {
  let model: FakeModel
  before(async () => { model = await startFakeModel() })
  after(() => model.close())

  /** The ready-made session types with the scripted model and without packages from the network. */
  function sessionTypes(development: Record<string, unknown>): Record<string, string> {
    return Object.fromEntries(SESSION_TYPES.map((name) => {
      const { setup, permissions, guardrails } = parse(readFileSync(join(TEMPLATES, sessionFile(name)), 'utf8')) as Record<string, unknown>
      return [sessionFile(name), stringify({ ...development, description: name, setup, permissions, guardrails })]
    }))
  }

  test('B12: a feature with a refused design and a correction, and then a bug, go into the local main', { timeout: TIME_LIMIT + 30_000 }, async () => {
    const { project, env, git, agent } = createSessionProject(model, {
      files: {
        'src/shop/__init__.py': '',
        'src/shop/cart.py': 'class Cart:\n    def total(self) -> int:\n        return 0\n',
        'tests/test_cart.py': 'import unittest\nfrom shop.cart import Cart\n\n\nclass CartTest(unittest.TestCase):\n    def test_type(self):\n        self.assertIsInstance(Cart().total(), int)\n',
        '.gitignore': '__pycache__/\n',
      },
    })
    const inProject = (program: string, ...args: string[]) => execFileSync(program, args, { cwd: project, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
    const lpm = (...args: string[]) => runLpm(project, ...args)
    for (const [path, text] of Object.entries(sessionTypes(parse(readFileSync(join(project, sessionFile('dev')), 'utf8')) as Record<string, unknown>))) writeFileSync(join(project, path), text)

    cpSync(join(TEMPLATES, '.asm/guardrails'), join(project, '.asm/guardrails'), { recursive: true, filter: (path) => !/guardrails\/(tests|approval-paths)/.test(path) })

    inProject('cdec', 'init', '--lang', 'python', '--source', 'src')
    inProject('pmt', 'init')
    inProject('pmt', 'goal', 'new', 'returns', '--title', 'Returns', '--description', 'Half of the returns need no call.')
    inProject('pmt', 'capability', 'new', 'sales', '--title', 'Sell')
    inProject('pmt', 'feature', 'new', 'refunds', '--capability', 'sales', '--title', 'Refunds')
    const document = join(project, 'docs/product/sales/refunds.feature.md')
    const requirements = readFileSync(document, 'utf8').replace(/depends_on:.*/, 'depends_on: []').replace(/<!-- Write what[^]*?-->/, 'A buyer gets money back.').replace(/<!-- Write each[^]*?-->/, '- FR-001: The amount of a refund is 5.').replace(/<!-- Record each[^]*?-->/, 'No questions: the rule is one number.').replace('status: planned', 'status: in_development')

    const boardSetup = await agent('lpm', 'init', '--yes', '--test-command', 'PYTHONPATH=src python3 -m unittest discover -s tests')
    assert.equal(boardSetup.code, 0, boardSetup.stderr)
    const squadSetup = await agent('squad', 'new', 'shop', 'developer', '--yes')
    assert.equal(squadSetup.code, 0, squadSetup.stderr)
    const squadFile = join(project, '.asm/squads/shop.squad.yml')
    const squad = parse(readFileSync(squadFile, 'utf8')) as { agents: Record<string, object> }
    writeFileSync(squadFile, stringify({ ...squad, agents: Object.fromEntries(Object.entries(squad.agents).map(([name, settings]) => [name, { ...settings, poll_interval: '1s' }])) }))

    lpm('me', 'Human Supervisor')

    const scripts = createFolder({})
    const issues = () => readdirSync(join(project, '.lpm/board'), { recursive: true, encoding: 'utf8' })
      .filter((path) => path.endsWith('_issue.md'))
      .map((path) => parse(readFileSync(join(project, '.lpm/board', path), 'utf8').split('---\n')[1] ?? '') as Issue)
    const find = (title: string) => {
      const issue = issues().find((candidate) => candidate.title === title)
      assert.ok(issue, `The board has no "${title}".`)
      return issue
    }
    const HELPERS = `set -e
board=\${LPM_BOARD_PATH:?}
ticket() { grep -lrx "title: $1" "$board/board" --include=_issue.md | sed -e 's|/_issue.md$||' -e 's|.*/||' | head -1; }
NEW() {
  id=$(lpm new "$1" "$2" --parent "$3" | sed -n 's/^Created \\([^ ]*\\).*/\\1/p')
  lpm set "$id" --body-file ${scripts}/body.md > /dev/null
  case "$1" in
${Object.entries(CONDITIONS).map(([type, names]) => `    ${type}) for name in ${names.join(' ')}; do lpm conditions add "$id" $name --use $name > /dev/null; done;;`).join('\n')}
  esac
  echo "$id"
}
`
    for (const [title, script] of Object.entries(SCRIPTS)) writeFileSync(join(scripts, `${title}.sh`), HELPERS + script)
    // The prompt of a ticket also has the text of its feature. All tickets thus have the same text, and the title selects the script.
    writeFileSync(join(scripts, 'work.sh'), `title=$(find "$LPM_BOARD_PATH/board" -path "*/$ASM_TICKET/_issue.md" -exec sed -n 's/^title: //p' {} +)\nexec sh "${scripts}/$title.sh"\n`)
    writeFileSync(join(scripts, 'body.md'), `RUN sh ${scripts}/work.sh\n`)

    /** Plans a feature as the skill asm-assign-tickets tells: the registry template, then the assignees, the bodies and the conditions. */
    const plan = (template: string, epicTitle: string, title: string, assignees: string[]) => {
      const [, id = ''] = new RegExp(`(TPL-\\d+) [^\\n]*\\n[^\\n]*\\n +${template}\\. `).exec(lpm('template', 'list')) ?? []
      assert.ok(id, lpm('template', 'list'))
      lpm('new', 'epic', epicTitle, '--assignee', 'Human Supervisor')
      const known = new Set(issues().map((issue) => issue.id))
      lpm('template', 'apply', id, '--under', find(epicTitle).id, '--set', `title=${title}`)
      const created = issues().filter((issue) => !known.has(issue.id)).sort((left, right) => Number(left.id.split('-')[1]) - Number(right.id.split('-')[1]))
      assert.equal(created.length, assignees.length)
      for (const [index, issue] of created.entries()) {
        if (SCRIPTS[issue.title]) lpm('set', issue.id, '--body-file', join(scripts, 'body.md'))
        for (const name of CONDITIONS[issue.type] ?? []) lpm('conditions', 'add', issue.id, name, '--use', name)
        if (assignees[index] === 'Human Supervisor') lpm('conditions', 'add', issue.id, 'human', '--use', 'human')
      }
      return () => created.forEach(({ id: issue, type }, index) => lpm('move', issue, ...(type === 'feature' ? [] : ['--status', 'ready']), '--assignee', assignees[index] ?? ''))
    }
    const SENIOR = 'Senior Developer'
    const assignFeature = plan('Feature', 'Sell', 'Refunds', ['supervisor', 'Human Supervisor', SENIOR, 'supervisor', SENIOR, SENIOR, 'Developer', 'Product Manager'])
    writeFileSync(document, requirements.replace('tickets: []', `tickets: [${find('Refunds').id}]`))
    assignFeature()
    git('add', '--all')
    git('commit', '--quiet', '--message', 'squad')

    const log = join(scripts, 'squad.log')
    writeFileSync(log, '')
    const run = spawn(process.execPath, [CLI, 'squad', 'up', 'shop'], { cwd: project, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] })
    const ended = new Promise((resolve) => run.on('close', resolve))
    for (const stream of [run.stdout, run.stderr]) stream.on('data', (data: Buffer) => appendFileSync(log, data))
    const output = () => readFileSync(log, 'utf8')
    const deadline = Date.now() + TIME_LIMIT
    const waitFor = async (title: string) => {
      while (find(title).status !== 'done') {
        assert.doesNotMatch(output(), /\[worker\] \S+: not complete/)
        assert.ok(Date.now() < deadline && run.exitCode === null, `${title} is not done.\n${JSON.stringify(issues(), null, 1)}\n${output()}`)
        await sleep(1000)
      }
    }
    try {
      // The work waits for the person.
      await sleep(3000)
      assert.equal(find('Design Refunds').status, 'ready')
      lpm('task', 'done', find('Approve the requirements of Refunds').id)
      await waitFor('Refunds')

      const assignBug = plan('Bug', 'Maintenance', 'Wrong total', ['supervisor', 'troubleshooter', 'Product Manager'])
      inProject('pmt', 'bug', 'new', 'wrong-total', '--title', 'Wrong total')
      inProject('pmt', 'link', 'wrong-total', 'refunds')
      git('add', '--all')
      git('commit', '--quiet', '--message', 'Report a bug')
      assignBug()
      await waitFor('Wrong total')
    } finally {
      run.kill('SIGINT')
      await ended
    }

    for (const { title, status } of issues().filter((issue) => !['Sell', 'Maintenance'].includes(issue.title))) assert.equal(status, 'done', title)
    // The epics wait for the person.
    assert.deepEqual(['Sell', 'Maintenance'].map((title) => find(title).status), ['to_review', 'to_review'])
    assert.equal(git('branch', '--show-current').trim(), 'main')
    assert.equal(git('status', '--porcelain'), '')
    const cart = git('show', 'main:src/shop/cart.py')
    assert.match(cart, /class Refund: {2}# money that goes back\n {4}def amount\(self\) -> int:\n {8}return 5/)
    assert.match(cart, /return 1/)
    assert.doesNotMatch(cart, /pay/)
    assert.match(git('show', 'main:docs/product/sales/refunds.feature.md'), /^status: released$/m)
    assert.doesNotMatch(git('show', 'main:.cdec/main/rules.yaml'), /locked-plan/)
    // One commit for each ticket with changes, one merge for each feature, and each author is an agent.
    const merges = git('log', '--first-parent', '--merges', '--format=%s', 'main').trim().split('\n')
    assert.deepEqual(merges, ['Wrong total', 'Refunds'].map((title) => `Merge branch 'feature/${find(title).id}'`))
    const authors = git('log', '--no-merges', '--format=%an: %s', 'main').trim().split('\n').filter((line) => !line.startsWith('Test: '))
    assert.equal(authors.length, 9, authors.join('\n'))
    for (const author of authors) assert.match(author, /^RS-\d+: [A-Z\d]+-\d+: /)
  })
})
