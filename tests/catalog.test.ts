import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { findProfileDir, PluginCatalog } from '../src/catalog.js'

const profile = findProfileDir()
const linked = join(profile, 'node_modules', 'billion-context', 'dist', 'index.js')

test('the profile directory is found', () => {
  assert.match(profile, /profiles[\\/].+$/)
  assert.ok(existsSync(join(profile, 'package.json')))
})

test(
  'a path under a linked plugin resolves to that plugin',
  { skip: !existsSync(linked) && 'billion-context is not installed in this profile' },
  () => {
    const catalog = new PluginCatalog(profile)
    const hit = catalog.match(linked)
    assert.ok(hit, 'no plugin matched')
    assert.equal(hit.id, 'billion-context')
  },
)

test('file paths outside every plugin are not attributed', () => {
  const catalog = new PluginCatalog(profile)
  assert.equal(catalog.match('/usr/bin/node'), null)
})
