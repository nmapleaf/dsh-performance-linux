import assert from 'node:assert/strict'
import test from 'node:test'
import { bootTimeMs, parseStat, readPssKb, readSystem, scanStats } from '../src/proc.js'

const STAT =
  '1234 (node server) S 1 1234 1234 0 -1 4194304 100 0 0 0 30 12 0 0 20 0 7 0 4567 1000 50'

test('parseStat reads name, parent, cpu ticks, start time and threads', () => {
  const line = parseStat(1234, STAT)
  assert.ok(line)
  assert.equal(line.name, 'node server')
  assert.equal(line.ppid, 1)
  assert.equal(line.ticks, 42)
  assert.equal(line.startTicks, 4567)
  assert.equal(line.threads, 7)
})

test('the machine counters are plausible', () => {
  const system = readSystem()
  assert.ok(system.cpuTotal > 0)
  assert.ok(system.cpuIdle >= 0)
  assert.ok(system.cpuIdle <= system.cpuTotal)
  assert.ok(system.memTotalKb > 0)
  assert.ok(system.memAvailableKb <= system.memTotalKb)
})

test('the table scan sees this test process and a boot time in the past', () => {
  const stats = scanStats()
  assert.ok(stats.has(process.pid))
  assert.ok(bootTimeMs() < Date.now())
})

test('PSS is readable for this process and missing for a dead one', () => {
  const pss = readPssKb(process.pid)
  assert.ok(pss !== null && pss > 0, String(pss))
  assert.equal(readPssKb(2 ** 22 + 7), null)
})
