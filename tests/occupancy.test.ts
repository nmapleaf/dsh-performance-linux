import assert from 'node:assert/strict'
import test from 'node:test'
import { HISTORY_MS, type PluginInfo, type Sample } from '../src/contracts.js'
import {
  diffExited,
  downsample,
  ownerCpu,
  pluginRows,
  programCpu,
  windowStats,
  WINDOW_MS,
} from '../src/client/occupancy.js'

function sample(time: number, overrides: Partial<Sample> = {}): Sample {
  return {
    time,
    intervalMs: 2000,
    cores: 8,
    cpu: 1,
    memory: 100,
    system: { cpu: 10, used: 1000, total: 2000 },
    programs: [],
    attribution: { state: 'running', windowMs: 2000, owners: [] },
    collector: { scanMs: 3, processCount: 100 },
    ...overrides,
  }
}

test('windowStats averages by sample interval and skips missing values', () => {
  const history = [sample(0, { cpu: 1 }), sample(2000, { cpu: 3 }), sample(4000, { cpu: 3 })]
  const stats = windowStats(history, (entry) => entry.cpu)
  assert.equal(stats.avg, 7 / 3)
  assert.deepEqual(stats.points, [1, 3, 3])

  const half = windowStats(history, (entry) => new Map([[0, 1], [4000, 3]]).get(entry.time))
  assert.equal(half.avg, 2, 'the missing sample must not be counted as zero')
})

test('windowStats ignores samples older than its window', () => {
  const now = 10 * 60_000
  const history = [sample(now - WINDOW_MS - 5000, { cpu: 100 }), sample(now, { cpu: 2 })]
  const stats = windowStats(history, (entry) => entry.cpu)
  assert.equal(stats.avg, 2)
  assert.deepEqual(stats.points, [2])
})

test('downsample keeps the average of each bucket', () => {
  const values = Array.from({ length: 10 }, (_, index) => index)
  const points = downsample(values, 5)
  assert.equal(points.length, 5)
  assert.deepEqual(points, [0.5, 2.5, 4.5, 6.5, 8.5])
  assert.deepEqual(downsample([1, 2, 3], 48), [1, 2, 3])
})

test('ownerCpu is only defined while attribution is running', () => {
  const running = sample(0, {
    cores: 4,
    attribution: {
      state: 'running',
      windowMs: 2000,
      owners: [
        { id: 'core', label: 'DSH 内核', cpuMs: 400 },
        { id: 'runtime', label: '其他', cpuMs: 1600 },
      ],
    },
  })
  // 400 ms out of 2000 ms on 4 cores is 5% of the machine.
  assert.equal(ownerCpu(running, 'core'), 5)
  assert.equal(ownerCpu(running, 'missing'), undefined)

  const paused: Sample = { ...running, attribution: { ...running.attribution, state: 'paused' } }
  assert.equal(ownerCpu(paused, 'core'), undefined)
})

test('programCpu looks programs up by id', () => {
  const program = {
    id: 'mcp-1',
    name: 'lark-mcp',
    kind: 'mcp' as const,
    group: 'tools' as const,
    cpu: 2.5,
    memory: 1024,
    processes: 3,
    pids: [1, 2, 3],
    started: 0,
  }
  const entry = sample(0, { programs: [program] })
  assert.equal(programCpu(entry, 'mcp-1'), 2.5)
  assert.equal(programCpu(entry, 'nope'), undefined)
})

test('pluginRows lists plugins with no processes and reads the last sample', () => {
  const plugins: PluginInfo[] = [
    { id: 'alpha', label: 'Alpha', version: '1.0.0' },
    { id: 'beta', label: 'Beta', version: '2.0.0' },
  ]
  const attributed = (cpuMs: number, state: 'running' | 'paused' = 'running'): Sample =>
    sample(0, {
      cores: 4,
      attribution: {
        state,
        windowMs: 2000,
        owners: [{ id: 'alpha', label: 'Alpha', cpuMs }],
      },
      programs: [
        {
          id: 'alpha',
          name: 'alpha serve',
          kind: 'mcp',
          group: 'tools',
          cpu: 0,
          memory: 10,
          processes: 2,
          pids: [1, 2],
          started: 0,
          plugin: plugins[0],
        },
      ],
    })
  const rows = pluginRows([attributed(100), attributed(200)], plugins)
  assert.equal(rows.length, 2)
  assert.equal(rows[0]?.plugin.id, 'alpha')
  assert.equal(rows[0]?.processes, 2)
  assert.equal(rows[1]?.plugin.id, 'beta')
  assert.equal(rows[1]?.processes, 0, 'a plugin with no processes still appears')
})

test('diffExited records programs that disappeared and trims by window', () => {
  const gone = {
    id: 'shell',
    name: 'bash',
    kind: 'command' as const,
    group: 'tools' as const,
    cpu: 0.5,
    memory: 20,
    processes: 1,
    pids: [42],
    started: 1000,
  }
  const previous = sample(1000, { programs: [gone] })
  const next = sample(3000, { programs: [{ ...gone, id: 'live', name: 'node' }] })

  const exited = diffExited(previous, next, [])
  assert.equal(exited.length, 1)
  assert.equal(exited[0]?.id, 'shell')
  assert.equal(exited[0]?.ended, 3000)

  // A sample without any programs (failed read) must not wipe the list.
  assert.equal(diffExited(null, next, exited).length, 1)
  assert.equal(diffExited(sample(3000), sample(4000), exited).length, 1)

  const stale = { ...exited[0]!, ended: next.time - HISTORY_MS - 1000 }
  const kept = diffExited(sample(next.time - 1), sample(next.time, { programs: [gone] }), [stale])
  assert.equal(kept.length, 0, 'entries older than one hour are dropped')
})

test('pluginRows reports idle plugins as zero when attribution was running', () => {
  const plugin = { id: 'idle-plugin', label: 'Idle', version: '1.0.0' }
  const history = [sample(0), sample(2000)]
  const rows = pluginRows(history, [plugin], 0)
  assert.equal(rows[0]?.stats.avg, 0)
  assert.equal(rows[0]?.stats.points.length, 0)
  const unknown = pluginRows(history, [plugin], null)
  assert.equal(unknown[0]?.stats.avg, null)
})
