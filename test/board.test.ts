import assert from 'node:assert/strict'
import { homedir } from 'node:os'
import { join, relative } from 'node:path'
import { describe, test } from 'node:test'
import { loadSessionType } from '../src/infrastructure/settings.ts'
import { BoardIssues } from '../src/infrastructure/tickets/board-issues.ts'
import { BoardLocation } from '../src/infrastructure/tickets/board-location.ts'
import { loadWorker } from '../src/infrastructure/tickets/worker-file.ts'
import { initBoard, NO_LPM, runLpm } from './lpm-board.ts'
import { createFolder, sessionFile } from './support.ts'

function createBoard(): string {
  const folder = createFolder({})
  initBoard(folder)
  return folder
}

/** Runs the action with this value of LPM_BOARD_PATH, and returns the value after the action. */
function withVariable(value: string | undefined, action: () => void): string | undefined {
  const before = process.env.LPM_BOARD_PATH
  const set = (text: string | undefined) => { if (text === undefined) delete process.env.LPM_BOARD_PATH; else process.env.LPM_BOARD_PATH = text }
  set(value)
  try {
    action()
    return process.env.LPM_BOARD_PATH
  } finally {
    set(before)
  }
}

describe('board issues', () => {
  test('C7: only the ids of issues stay, each one time and as the board writes it', { skip: NO_LPM }, () => {
    const board = createBoard()
    runLpm(board, 'new', 'program', 'Program')
    runLpm(board, 'new', 'person', 'Ana')
    withVariable(join(board, '.lpm'), () => assert.deepEqual(new BoardIssues().existing(['UTF-8', 't-1', 'T-1', 'T-2', 'RS-1']), ['T-1']))
  })

  test('C7: without a shared board, no text is an issue', () => {
    withVariable(undefined, () => assert.deepEqual(new BoardIssues().existing(['T-1']), []))
  })

  test('C7: a board with an error gives no issue, and does not stop the session', () => {
    withVariable(createFolder({}), () => assert.deepEqual(new BoardIssues().existing(['T-1']), []))
  })
})

describe('board location', { skip: NO_LPM }, () => {
  const [project, other, third] = [createBoard(), createBoard(), createBoard()]

  test('the path of the file comes first, then LPM_BOARD_PATH, then the board of the project', () => {
    withVariable(third, () => {
      assert.equal(new BoardLocation(project, other).folder, other)
      assert.equal(new BoardLocation(project).folder, third)
    })
    withVariable(undefined, () => assert.equal(new BoardLocation(project).folder, project))
  })

  test('the path can be the folder .lpm, and a relative path starts from the project', () => {
    withVariable(undefined, () => {
      assert.equal(new BoardLocation(project, join(other, '.lpm')).folder, other)
      assert.equal(new BoardLocation(project, relative(project, other)).folder, other)
    })
  })

  // A search in the folders above could find the board of a different project.
  test('a path without a board is an error that names the path', () => {
    const empty = join(other, 'empty')
    assert.throws(() => new BoardLocation(project, empty), (error: Error) => error.message.includes(empty))
    assert.throws(() => new BoardLocation(project, '~/no-board-here'), (error: Error) => error.message.includes(join(homedir(), 'no-board-here')))
    withVariable(empty, () => assert.throws(() => new BoardLocation(project), /LPM_BOARD_PATH/))
  })

  test('share gives the board to the programs that this one starts', () => {
    assert.equal(withVariable(third, () => new BoardLocation(project, other).share()), join(other, '.lpm'))
  })

  test('without a board, share changes nothing, and only the folder is an error', () => {
    const empty = createFolder({})
    assert.equal(withVariable(undefined, () => new BoardLocation(empty).share()), undefined)
    withVariable(undefined, () => assert.throws(() => new BoardLocation(empty).folder, /lpm init/))
  })

  test('a session type and a worker file can name the board, but a flavor and a route cannot', () => {
    const load = (session: string, worker = '') => {
      const folder = createFolder({ [sessionFile('dev')]: `model: a/b\n${session}`, '.asm/workers/night.yml': `session_type: dev\nidentity: RS-1\nprovider: { command: [x] }\n${worker}` })
      return [loadSessionType(folder, 'dev').board, loadWorker(folder, 'night').board]
    }
    assert.deepEqual(load('board: ../plan\n', 'board: ~/plan\n'), ['../plan', '~/plan'])
    assert.deepEqual(load(''), [undefined, undefined])
    assert.throws(() => load('flavors: { python: { board: x } }\n'), /flavors\.python.*board/s)
    assert.throws(() => load('', 'route: [{ when: { type: bug }, set: { board: x } }]\n'), /route\.0\.set.*board/s)
  })
})
