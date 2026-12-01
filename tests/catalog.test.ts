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

test('a linked install still finds its profile without the environment hint', () => {
  const saved = process.env.DSH_PROFILE_DIR
  delete process.env.DSH_PROFILE_DIR
  try {
    const found = findProfileDir()
    assert.match(found, /profiles[\\/]web$/)
    assert.ok(existsSync(join(found, 'node_modules', 'dsh-performance-linux')))
  } finally {
    if (saved !== undefined) process.env.DSH_PROFILE_DIR = saved
  }
})
