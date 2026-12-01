/**
 * Host half of the plugin: one POST route that serves samples, the plugin list
 * and the profiling switch. The client polls it on a cadence it owns.
 */
import { API_PATH, type ApiRequest, type PssResult, type Sample } from './contracts.js'
import { PluginCatalog } from './catalog.js'
import { Collector } from './collector.js'
import { HostProfiler } from './profiler.js'
import { readPssKb } from './proc.js'

export const name = 'performance-linux'
export const inject = ['connection']

interface Logger {
  info(message: string): void
  warn(message: string): void
  error(message: string): void
}

interface HostContext {
  connection: {
    fetch: {
      register(route: {
        path: string
        methods: string[]
        requestBody: 'buffered'
        fetch: (request: Request) => Promise<Response>
      }): () => void
    }
  }
  effect(execute: () => (() => void) | void, label?: string): void
  logger?: Logger
}

const SILENT: Logger = { info() {}, warn() {}, error() {} }

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  })
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export function apply(ctx: HostContext, _config: unknown): void {
  const log = ctx.logger ?? SILENT
  const catalog = new PluginCatalog()
  const profiler = new HostProfiler(catalog)
  const collector = new Collector({ catalog, profiler })

  let cached: Sample | null = null
  let cachedAt = 0
  let inflight: Promise<Sample> | null = null

  // The sidebar and the panel can poll at the same moment; both get one sample.
  const sampleNow = (): Promise<Sample> => {
    if (cached && Date.now() - cachedAt < 900) return Promise.resolve(cached)
    if (inflight) return inflight
    inflight = collector
      .sample()
      .then((sample) => {
        cached = sample
        cachedAt = Date.now()
        return sample
      })
      .finally(() => {
        inflight = null
      })
    return inflight
  }

  const respond = async (request: Request): Promise<Response> => {
    let body: ApiRequest
    try {
      body = (await request.json()) as ApiRequest
    } catch {
      return json({ error: { message: '请求体不是 JSON' } }, 400)
    }
    try {
      switch (body.action) {
        case 'sample':
          return json(await sampleNow())
        case 'plugins':
          return json({ plugins: catalog.list(), profile: catalog.dir })
        case 'profiling': {
          const ok = body.enabled ? await profiler.resume() : await profiler.pause()
          // The next poll must see the new state, not a sample taken before the switch.
          if (ok) {
            cached = null
            cachedAt = 0
          }
          return json({ ok, state: profiler.status })
        }
        case 'pss': {
          const pids = Array.isArray(body.pids)
            ? body.pids.filter((pid) => Number.isInteger(pid) && pid > 0).slice(0, 512)
            : []
          const result: PssResult = { pssKb: 0, counted: 0 }
          for (const pid of pids) {
            const pss = readPssKb(pid)
            if (pss === null) continue
            result.pssKb += pss
            result.counted += 1
          }
          return json(result)
        }
        default:
          return json({ error: { message: `未知操作：${String((body as { action?: unknown }).action)}` } }, 400)
      }
    } catch (error) {
      log.error(`[performance-linux] ${errorMessage(error)}`)
      return json({ error: { message: errorMessage(error) } }, 500)
    }
  }

  ctx.effect(
    () =>
      ctx.connection.fetch.register({
        path: API_PATH,
        methods: ['POST'],
        requestBody: 'buffered',
        fetch: respond,
      }),
    'performance-linux: api',
  )

  ctx.effect(
    () => () => {
      profiler.dispose()
    },
    'performance-linux: profiler',
  )

  void profiler
    .start()
    .then(() => {
      log.info(`[performance-linux] host pid ${collector.pid}, profiler ${profiler.status}, profile ${catalog.dir}`)
    })
    .catch((error: unknown) => {
      log.warn(`[performance-linux] profiler unavailable: ${errorMessage(error)}`)
    })
}
