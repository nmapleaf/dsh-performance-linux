/**
 * One polling loop shared by the sidebar entry and the panel.
 *
 * The entry polls every three seconds, the open panel every two; both read the
 * same snapshot, so two plugins mounted at once never double the work.
 */
import { API_PATH, CADENCE, HISTORY_MS, type ApiRequest, type Sample } from '../contracts.js'
import { diffExited, type ExitedProgram } from './occupancy.js'

export interface Snapshot {
  sample: Sample | null
  history: Sample[]
  /** Programs that left the tree in the last hour. */
  exited: ExitedProgram[]
  error: string | null
  loading: boolean
  updatedAt: number
}

type Fetcher = (input: string, init?: RequestInit) => Promise<Response>

interface TransportWindow {
  __DSH_TRANSPORT__?: { fetch?: Fetcher }
  fetch: Fetcher
}

function resolveFetcher(): Fetcher {
  const scope = window as unknown as TransportWindow
  if (scope.__DSH_TRANSPORT__?.fetch) return scope.__DSH_TRANSPORT__.fetch
  return (input, init) => scope.fetch(input, init)
}

export async function post<T>(payload: ApiRequest): Promise<T> {
  const fetcher = resolveFetcher()
  const init: RequestInit = {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify(payload),
  }
  if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
    init.signal = AbortSignal.timeout(8000)
  }
  const response = await fetcher(API_PATH, init)
  const text = await response.text()
  let parsed: unknown = null
  try {
    parsed = text ? JSON.parse(text) : null
  } catch {
    parsed = null
  }
  if (!response.ok) {
    const message = (parsed as { error?: { message?: string } } | null)?.error?.message
    throw new Error(message ?? `请求失败（HTTP ${response.status}）`)
  }
  return parsed as T
}

export class SampleStore {
  private snapshot: Snapshot = { sample: null, history: [], exited: [], error: null, loading: false, updatedAt: 0 }
  private listeners = new Set<() => void>()
  private timer: ReturnType<typeof setTimeout> | null = null
  private pending: Promise<void> | null = null
  private pageOpen = false

  getSnapshot = (): Snapshot => this.snapshot

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    if (this.listeners.size === 1) this.schedule(0)
    return () => {
      this.listeners.delete(listener)
      if (this.listeners.size === 0) this.stop()
    }
  }

  /** The panel tells the loop it is visible, so the cadence can tighten. */
  setPageOpen = (open: boolean): void => {
    if (this.pageOpen === open) return
    this.pageOpen = open
    this.schedule(open ? CADENCE.page : this.cadence())
  }

  async refreshNow(): Promise<void> {
    if (this.pending) return this.pending
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
    return this.refresh()
  }

  private cadence(): number {
    if (typeof document !== 'undefined' && document.hidden) return CADENCE.failed
    return this.pageOpen ? CADENCE.page : CADENCE.idle
  }

  private schedule(delay: number): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = setTimeout(() => {
      void this.refresh()
    }, delay)
  }

  private stop(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
  }

  private emit(patch: Partial<Snapshot>): void {
    this.snapshot = { ...this.snapshot, ...patch }
    for (const listener of this.listeners) listener()
  }

  private refresh(): Promise<void> {
    if (this.pending) return this.pending
    this.pending = this.run().finally(() => {
      this.pending = null
    })
    return this.pending
  }

  private async run(): Promise<void> {
    this.timer = null
    if (this.listeners.size === 0) return
    this.emit({ loading: true })
    try {
      const sample = await post<Sample>({ action: 'sample' })
      const history = [...this.snapshot.history, sample].filter((entry) => sample.time - entry.time <= HISTORY_MS)
      const exited = diffExited(this.snapshot.sample, sample, this.snapshot.exited)
      this.emit({ sample, history, exited, error: null, loading: false, updatedAt: Date.now() })
    } catch (error) {
      this.emit({ error: error instanceof Error ? error.message : String(error), loading: false })
    }
    if (this.listeners.size > 0) this.schedule(this.cadence())
  }
}

export const store = new SampleStore()
