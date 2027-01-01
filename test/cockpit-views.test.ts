import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { stripVTControlCharacters } from 'node:util'
import { visibleWidth } from '@earendil-works/pi-tui'
import type { SquadOverview, WorkerOverview } from '../src/application/overview.ts'
import type { Activity } from '../src/domain/session.ts'
import type { WorkerRun } from '../src/domain/worker-run.ts'
import { ScreenText } from '../src/entry/screen-text.ts'
import { SquadView } from '../src/entry/squad-view.ts'
import { WorkerView } from '../src/entry/worker-view.ts'

const ago = (seconds: number) => new Date(Date.now() - seconds * 1000).toISOString()
const price = (amount: number, isComplete = true) => ({ amount, isComplete })

const ACTIVITY: Activity = {
  usage: {}, tools: {}, skills: {}, agents: {}, messages: [],
  report: 'The rounding test fails for 3 items. I correct total() next.',
  recent: [{ time: ago(20), tool: 'shell', target: 'pytest tests/test_cart.py', seconds: 12 }, { time: ago(4), tool: 'edit', target: 'src/cart.py' }],
}

function createRun(activity: Partial<Activity> = {}): WorkerRun {
  return {
    id: 'r1', agent: 'python-developer', squad: 'shop', session_type: 'developer+python', model: 'anthropic/claude-sonnet-5-6', folder: '/p', started: ago(8040), phase: 'working', phase_since: ago(1080), cost: 8.67, has_price: true,
    ticket: {
      id: 'SH-33', title: 'Discount codes', started: ago(1080), attempt: 2, start: { commit: 'a', branch: 'feature/SH-12' }, home: { commit: 'a' }, activity: { ...ACTIVITY, ...activity },
      changes: [{ path: 'src/cart.py', status: 'M', added: 14, deleted: 3 }], checks: [{ name: 'tests', blocks: 1, reason: '2 tests failed' }],
    },
  }
}

const DEVELOPER: WorkerOverview = { agent: 'python-developer', role: 'Python Developer', session_type: 'developer+python', model: 'anthropic/claude-sonnet-5-6', state: 'working', isActive: true, run: createRun(), cost: price(9.87), ticketCost: price(1.2) }
const STOPPED: WorkerOverview = { agent: 'troubleshooter', session_type: 'troubleshooter', model: 'anthropic/claude-opus-5-6', state: 'stopped', isActive: false, cost: price(0) }

const SQUAD: SquadOverview = {
  name: 'shop', workers: [DEVELOPER, STOPPED],
  needsPerson: [{ id: 'SH-31', title: 'Cart rounding', reason: 'parked', agent: 'senior-developer', message: 'HANDOVER: the test is red', since: ago(720) }],
  completed: [{ id: 'SH-30', title: 'Basket', result: 'done', attempts: 2, agents: ['python-developer'], seconds: 1440, cost: price(2.31) }, { id: 'SH-29', title: 'Login', result: 'escalated', attempts: 1, agents: ['other'], seconds: 3660, cost: price(0, false) }],
  upcoming: [{ id: 'SH-34', title: 'Totals', assignee: 'Python Developer', state: 'ready', blocked_by: [] }, { id: 'SH-36', title: 'Review', assignee: 'Senior Dev.', state: 'blocked', blocked_by: ['SH-34'] }],
  costToday: price(18.42), costTotal: price(143.9, false),
}

const SIZES = [80, 120, 200].map((width) => ({ width, rows: 24 }))
const squadText = (squad: SquadOverview, width = 120, selected = '') => new SquadView().render(squad, { width, rows: 24 }, selected).map(stripVTControlCharacters)
const workerText = (worker: WorkerOverview, width = 120) => new WorkerView().render(worker, SQUAD, { width, rows: 24 }).map(stripVTControlCharacters)

describe('the views of the cockpit', () => {
  for (const { width, rows } of SIZES) {
    test(`with ${width} columns, each line fits and no fact of the first columns is lost`, () => {
      const lines = [...new SquadView().render(SQUAD, { width, rows }, 'worker python-developer'), ...new WorkerView().render(DEVELOPER, SQUAD, { width, rows })]
      for (const line of lines) assert.ok(visibleWidth(line) <= width, line)
      const text = lines.map(stripVTControlCharacters).join('\n')
      assert.match(text, /^shop · 1 of 2 working · 2h 14m · today \$18\.42 · all time \$143\.90\+$/m)
      assert.match(text, /^> python-developer +sonnet-5-6 +SH-33 +edit src\/c.* 18m +\$1\.20$/m)
      assert.match(text, /^ {2}troubleshooter +opus-5-6 +- +stopped +- +\$0\.00$/m)
      assert.match(text, /SH-30 +done +24m +\$2\.31 +×2/)
      assert.match(text, /SH-29 +escalated +1h 1m +no price +×1/)
      assert.match(text, /SH-36 +after SH-34/)
    })
  }

  test('"needs you" is there only when a ticket waits, and the selected ticket shows its message', () => {
    const waiting = squadText(SQUAD, 120, 'ticket SH-31').join('\n')
    assert.match(waiting, /NEEDS YOU\n> SH-31 +Cart rounding +parked by you +senior-developer +12m\n +HANDOVER: the test is red/)
    assert.doesNotMatch(squadText(SQUAD).join('\n'), /HANDOVER/)
    assert.doesNotMatch(squadText({ ...SQUAD, needsPerson: [] }).join('\n'), /NEEDS YOU/)
  })

  test('the text of an agent cannot control the terminal', () => {
    const run = createRun({ report: 'red \x1b[31mtext\x1b]0;title\x07 \r\nend', recent: [{ time: ago(1), tool: 'shell', target: 'printf "\x1b[2J"\necho' }] })
    const lines = [...new WorkerView().render({ ...DEVELOPER, run }, SQUAD, { width: 120, rows: 24 }), ...new SquadView().render({ ...SQUAD, workers: [{ ...DEVELOPER, run }] }, { width: 120, rows: 24 }, '')]
    assert.doesNotMatch(lines.map((line) => line.replace(/\x1b\[[\d;]*m/g, '')).join(''), /[\x00-\x1f]/)
    assert.doesNotMatch(lines.join(''), /\x1b\[31mtext|\x1b\[2J/)
  })

  test('a worker shows its ticket, its last message, its calls, its files and its checks', () => {
    const text = workerText(DEVELOPER).join('\n')
    assert.match(text, /^python-developer · developer\+python · anthropic\/claude-sonnet-5-6 · run 2h 14m · \$9\.87$/m)
    assert.match(text, /^SH-33 Discount codes · working · 18m · \$1\.20 · attempt 2 · feature\/SH-12$/m)
    assert.match(text, /LAST MESSAGE\nThe rounding test fails/)
    assert.match(text, /CHECK tests blocked 1 time: 2 tests failed/)
    // The newest call is the first.
    assert.match(text, /edit +src\/cart\.py +4s… +M +src\/cart\.py +\+14 -3\n[\d:]+ +shell +pytest/)
    // Only its own tickets.
    assert.match(text, /SH-30/)
    assert.doesNotMatch(text, /SH-29|SH-36/)
  })

  test('each state has its own text', () => {
    const activity = (values: Partial<WorkerOverview>) => SquadView.activity({ ...DEVELOPER, ...values })
    const since = { ...createRun(), phase_since: ago(180) }
    assert.equal(activity({ state: 'waiting' }), 'waits for a ticket')
    assert.equal(activity({ state: 'parking', run: since }), 'parking for 3m')
    assert.equal(activity({ state: 'failed' }), 'stopped with an error')
    assert.equal(activity({ state: 'crashed' }), 'crashed')
    assert.match(activity({ run: createRun({ checking_since: ago(9) }) }), /^runs the checks (9|10)s$/)
    assert.match(activity({ run: createRun({ recent: [{ time: ago(20), tool: 'shell', target: 'ls', seconds: 12 }] }) }), /^thinks (8|9)s$/)
  })

  test('the formats of time and cost', () => {
    assert.deepEqual([0, 59, 60, 3599, 3600, 90_000].map(ScreenText.duration), ['0s', '59s', '1m', '59m', '1h 0m', '1d 1h'])
    assert.deepEqual([price(0), price(0, false), price(1.5), price(1.5, false)].map(ScreenText.cost), ['$0.00', 'no price', '$1.50', '$1.50+'])
    assert.deepEqual(ScreenText.flow(['aaa', 'bbb', 'ccc'], 9), ['aaa · bbb', 'ccc'])
  })
})
