/**
 * CPU attribution through V8's sampling profiler (`node:inspector`).
 *
 * The profiler runs inside the host process. Each sample carries the stack that
 * was executing; the nearest frame that belongs to a plugin directory is that
 * plugin's share. Frames in DSH's own install directory count as the core, and
 * anything else (V8 internals, the Node runtime) counts as runtime.
 */
import { Session } from 'node:inspector/promises'
import { realpathSync } from 'node:fs'
import { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { AttrOwner, Attribution } from './contracts.js'
import type { PluginCatalog } from './catalog.js'

/** V8 wants microseconds; 2 ms keeps overhead small while staying statistically useful. */
const SAMPLE_INTERVAL_US = 2000
const CORE_ID = 'core'
const RUNTIME_ID = 'runtime'

interface ProfileNode {
  id: number
  callFrame?: { functionName?: string; url?: string }
  children?: number[]
}

interface CpuProfile {
  nodes: ProfileNode[]
  samples?: number[]
  timeDeltas?: number[]
}

type State = Attribution['state']

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** Directory of the running DSH package, when it can be resolved. */
function coreRoot(): string | null {
  const entry = process.argv[1]
  if (!entry) return null
  try {
    return dirname(dirname(realpathSync(entry)))
  } catch {
    return null
  }
}

export class HostProfiler {
  private session: Session | null = null
  private state: State = 'unavailable'
  private lastError: string | undefined
  private readonly coreDir: string | null
  private busy = false

  constructor(private readonly catalog: PluginCatalog) {
    this.coreDir = coreRoot()
  }

  get status(): State {
    return this.state
  }

  get error(): string | undefined {
    return this.lastError
  }

  async start(): Promise<void> {
    if (this.state === 'running' || this.session) return
    let session: Session | null = null
    try {
      session = new Session()
      session.connect()
      await session.post('Profiler.enable')
      await session.post('Profiler.setSamplingInterval', { interval: SAMPLE_INTERVAL_US })
      await session.post('Profiler.start')
      this.session = session
      this.state = 'running'
      this.lastError = undefined
    } catch (error) {
      // The half-open session is not in `this.session` yet; close it here.
      try {
        session?.disconnect()
      } catch {
        // already gone
      }
      this.state = 'unavailable'
      this.lastError = messageOf(error)
      this.disconnect()
    }
  }

  /** @returns whether the switch actually happened. */
  async pause(): Promise<boolean> {
    if (this.state !== 'running' || !this.session) return false
    if (this.busy) return false
    this.busy = true
    try {
      await this.session.post('Profiler.stop')
      this.state = 'paused'
      this.lastError = undefined
      return true
    } catch (error) {
      this.lastError = messageOf(error)
      this.state = 'unavailable'
      return false
    } finally {
      this.busy = false
      this.disconnect()
    }
  }

  /** @returns whether the profiler is running afterwards. */
  async resume(): Promise<boolean> {
    if (this.state === 'running') return true
    this.disconnect()
    await this.start()
    return this.status === 'running'
  }

  dispose(): void {
    // Closing the session stops the profiler; a disable command would race the
    // disconnect and never reach V8.
    this.disconnect()
    this.state = 'unavailable'
  }

  /**
   * Collect the profile for the window that just ended and start a new one.
   * @param windowMs - sampling window, for reporting only.
   */
  async take(windowMs: number): Promise<Attribution> {
    const heapUsedMb = Math.round((process.memoryUsage().heapUsed / (1024 * 1024)) * 10) / 10
    if (this.state === 'paused') return { state: 'paused', windowMs, owners: [], heapUsedMb }
    if (this.state !== 'running' || !this.session) {
      return { state: 'unavailable', windowMs, owners: [], heapUsedMb, error: this.lastError }
    }
    if (this.busy) return { state: this.state, windowMs, owners: [], heapUsedMb }
    this.busy = true
    try {
      const { profile } = (await this.session.post('Profiler.stop')) as unknown as { profile: CpuProfile }
      const owners = this.attribute(profile)
      await this.session.post('Profiler.start')
      this.lastError = undefined
      return { state: 'running', windowMs, owners, heapUsedMb }
    } catch (error) {
      this.lastError = messageOf(error)
      this.state = 'unavailable'
      this.disconnect()
      return { state: 'unavailable', windowMs, owners: [], heapUsedMb, error: this.lastError }
    } finally {
      this.busy = false
    }
  }

  /** Sum sample time per owner, walking up from the leaf frame until one is known. */
  private attribute(profile: CpuProfile): AttrOwner[] {
    const nodes = new Map<number, ProfileNode>()
    const parents = new Map<number, number>()
    for (const node of profile.nodes) {
      nodes.set(node.id, node)
      for (const child of node.children ?? []) parents.set(child, node.id)
    }
    const samples = profile.samples ?? []
    const deltas = profile.timeDeltas ?? []
    const cpuMs = new Map<string, number>()

    for (let i = 0; i < samples.length; i += 1) {
      const weight = Math.max(0, (deltas[i] ?? 0) / 1000)
      if (weight === 0) continue
      let id = samples[i]!
      let ownerId: string | null = null
      for (let depth = 0; depth < 64; depth += 1) {
        const node = nodes.get(id)
        if (!node) break
        const url = node.callFrame?.url ?? ''
        if (url.startsWith('file://')) {
          let path = ''
          try {
            path = fileURLToPath(url)
          } catch {
            path = ''
          }
          const plugin = this.catalog.match(path)
          if (plugin) {
            ownerId = plugin.id
            break
          }
          if (this.coreDir && path.startsWith(this.coreDir)) {
            ownerId = CORE_ID
            break
          }
        }
        const parent = parents.get(id)
        if (parent === undefined) break
        id = parent
      }
      const key = ownerId ?? RUNTIME_ID
      cpuMs.set(key, (cpuMs.get(key) ?? 0) + weight)
    }

    return [...cpuMs.entries()]
      .map(([id, ms]) => ({ id, label: this.labelOf(id), cpuMs: Math.round(ms * 10) / 10 }))
      .sort((a, b) => b.cpuMs - a.cpuMs)
  }

  private labelOf(id: string): string {
    if (id === CORE_ID) return 'DSH 内核'
    if (id === RUNTIME_ID) return '运行时与其他'
    return this.catalog.list().find((plugin) => plugin.id === id)?.label ?? id
  }

  private disconnect(): void {
    if (!this.session) return
    try {
      this.session.disconnect()
    } catch {
      // already gone
    }
    this.session = null
  }
}
