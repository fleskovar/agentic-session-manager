import assert from 'node:assert/strict'
import { globSync, readFileSync } from 'node:fs'
import { join, normalize } from 'node:path'
import { test } from 'node:test'

/** From the lowest layer to the highest. A file imports only from its own layer or from a lower one. */
const LAYERS = ['domain', 'infrastructure', 'application', 'entry']
const SOURCE = join(import.meta.dirname, '../src')

const layerOf = (file: string) => LAYERS.indexOf(file.split('/')[0] ?? '')

// cdec checks the types only, so this test finds a call of a function in a higher layer.
test('each file is in a layer and imports from no higher layer', () => {
  const files = globSync('**/*.ts', { cwd: SOURCE })
  assert.ok(files.length > 0)
  assert.deepEqual(files.filter((file) => layerOf(file) < 0), [])
  const imports = files.flatMap((file) => [...readFileSync(join(SOURCE, file), 'utf8').matchAll(/(?:from|import\()\s*'(\.[^']+)'/g)].map(([, path = '']) => ({ file, target: normalize(join(file, '..', path)) })))
  assert.ok(imports.length > 0)
  assert.deepEqual(imports.filter(({ file, target }) => layerOf(target) > layerOf(file)).map(({ file, target }) => `${file} -> ${target}`), [])
})
