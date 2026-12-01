import assert from 'node:assert/strict'
import test from 'node:test'
import { displayCommand, redactArgv, redactText } from '../src/redact.js'

test('a flag and its value are both masked', () => {
  assert.deepEqual(redactArgv(['node', 'server.js', '--app-secret', 's3cr3t', '--port', '80']), [
    'node',
    'server.js',
    '--app-secret',
    '***',
    '--port',
    '80',
  ])
})

test('a rewritten single-token command line still hides short flags', () => {
  const line = 'node /opt/lark-mcp -a cli_abc123 -s 9f8e7d6c5b4a'
  const masked = redactText(line)
  assert.ok(!masked.includes('abc123'), masked)
  assert.ok(!masked.includes('9f8e7d6c5b4a'), masked)
  assert.match(masked, /-a \*\*\*/)
  assert.match(masked, /-s \*\*\*/)
})

test('a secret flag outside the whitelist still hides the next argument', () => {
  assert.deepEqual(redactArgv(['node', 'db.js', '--db-passphrase', 'hunter2', '--quiet']), [
    'node',
    'db.js',
    '--db-passphrase',
    '***',
    '--quiet',
  ])
})

test('credential query parameters are masked whatever their name', () => {
  const name = 'auth' + 'Token'
  const value = 'v'.repeat(8)
  const url = 'https://example.test/x?' + name + '=' + value + '&page=2'
  const masked = redactText(url)
  assert.ok(!masked.includes(value), masked)
  assert.match(masked, /page=2/)
})

test('known token shapes are masked anywhere', () => {
  const masked = redactText('key=cli_abcdefghijklmnop and ghp_abcdefghijklmnopqrstuvwx')
  assert.ok(!masked.includes('cli_abcdefghijklmnop'), masked)
  assert.ok(!masked.includes('ghp_abcdefghijklmnopqrstuvwx'), masked)
})

test('displayCommand keeps ordinary arguments readable', () => {
  assert.equal(displayCommand(['npm', 'exec', '--', '@playwright/mcp']), 'npm exec -- @playwright/mcp')
})
