import assert from 'node:assert/strict'
import test from 'node:test'
import type { Sample } from '../src/contracts.js'
import { apply } from '../src/host.js'

interface Route {
  path: string
  methods: string[]
  fetch: (request: Request) => Promise<Response>
}

function harness(): { route: Route; cleanups: Array<() => void> } {
  const cleanups: Array<() => void> = []
  let route: Route | null = null
  const ctx = {
    connection: {
      fetch: {
        register(candidate: Route) {
          route = candidate
          return () => {
            route = null
          }
        },
      },
    },
    effect(execute: () => (() => void) | void) {
      const cleanup = execute()
      if (cleanup) cleanups.push(cleanup)
    },
    logger: { info() {}, warn() {}, error() {} },
  }
  apply(ctx as never, {})
  assert.ok(route, 'route was not registered')
  return { route: route as Route, cleanups }
}

const post = (route: Route, body: unknown): Promise<Response> =>
  route.fetch(
    new Request('http://127.0.0.1/api/dsh-performance-linux', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
  )

test('the route is a POST endpoint under the documented path', () => {
  const { route, cleanups } = harness()
  assert.equal(route.path, '/api/dsh-performance-linux')
  assert.deepEqual(route.methods, ['POST'])
  for (const cleanup of cleanups) cleanup()
})

test('a sample carries this process and the machine counters', async () => {
  const { route, cleanups } = harness()
  const response = await post(route, { action: 'sample' })
  assert.equal(response.status, 200)
  const sample = (await response.json()) as Sample
  assert.ok(sample.cores > 0)
  assert.ok(sample.system.total > 0)
  assert.ok(sample.programs.some((row) => row.pids.includes(process.pid)))
  assert.equal(typeof sample.collector.scanMs, 'number')
  for (const cleanup of cleanups) cleanup()
})

test('PSS is summed for the requested pids only', async () => {
  const { route, cleanups } = harness()
  const response = await post(route, { action: 'pss', pids: [process.pid, 2 ** 22 + 7, -1, 'x'] })
  assert.equal(response.status, 200)
  const result = (await response.json()) as { pssKb: number; counted: number }
  assert.equal(result.counted, 1)
  assert.ok(result.pssKb > 0)
  for (const cleanup of cleanups) cleanup()
})

test('an unknown action is a 400 and a broken body too', async () => {
  const { route, cleanups } = harness()
  assert.equal((await post(route, { action: 'nope' })).status, 400)
  const bad = await route.fetch(new Request('http://127.0.0.1/x', { method: 'POST', body: 'not json' }))
  assert.equal(bad.status, 400)
  for (const cleanup of cleanups) cleanup()
})
