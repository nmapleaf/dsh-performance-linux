/**
 * How the panel itself felt: long animation frames (a frame that took more than
 * 50 ms) and slow interactions (an event handler that took more than 200 ms).
 *
 * These numbers describe the browser tab that renders this page, not the DSH
 * host: the host never sees its own window. Browsers without LoAF fall back to
 * the long-task observer, and on older engines the card simply says so.
 */
const HISTORY_MS = 60 * 60 * 1000
const LONG_FRAME_MS = 50
const SLOW_EVENT_MS = 200

export interface UiStats {
  supported: boolean
  longFrames: number
  worstFrameMs: number
  slowEvents: number
  worstEventMs: number
}

interface Frame {
  at: number
  ms: number
}

let frames: Frame[] = []
let events: Frame[] = []
const listeners = new Set<() => void>()
let started = false
let version = 0
const snapshot: { value: UiStats } = {
  value: { supported: false, longFrames: 0, worstFrameMs: 0, slowEvents: 0, worstEventMs: 0 },
}

function record(frame: Frame): void {
  frames.push(frame)
  version += 1
  for (const listener of listeners) listener()
}

function prune(now: number): void {
  const cut = now - HISTORY_MS
  frames = frames.filter((frame) => frame.at >= cut)
  events = events.filter((event) => event.at >= cut)
}

type ObserveOptions = PerformanceObserverInit & { durationThreshold?: number }

function observe(type: string, options: ObserveOptions, onEntry: (entry: PerformanceEntry) => void): boolean {
  try {
    const observer = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) onEntry(entry)
    })
    observer.observe({ type, buffered: true, ...options } as PerformanceObserverInit)
    return true
  } catch {
    return false
  }
}

/** Start the observers once; safe to call from every mount. */
export function startResponsiveness(): void {
  if (started) return
  started = true
  const loaf = observe('long-animation-frame', { durationThreshold: LONG_FRAME_MS }, (entry) => {
    record({ at: performance.now(), ms: entry.duration })
  })
  const longTask = loaf
    ? true
    : observe('longtask', { durationThreshold: LONG_FRAME_MS }, (entry) => {
        record({ at: performance.now(), ms: entry.duration })
      })
  observe('event', { durationThreshold: SLOW_EVENT_MS }, (entry) => {
    events.push({ at: performance.now(), ms: entry.duration })
    for (const listener of listeners) listener()
  })
  snapshot.value = { ...snapshot.value, supported: longTask }
}

/** Current summary over the last hour. */
export function uiStats(): UiStats {
  if (frames.length > 0 || events.length > 0) prune(performance.now())
  const worstFrameMs = frames.reduce((max, frame) => Math.max(max, frame.ms), 0)
  const worstEventMs = events.reduce((max, event) => Math.max(max, event.ms), 0)
  const next: UiStats = {
    supported: snapshot.value.supported,
    longFrames: frames.length,
    worstFrameMs,
    slowEvents: events.length,
    worstEventMs,
  }
  snapshot.value = next
  return next
}

/** Subscribe to new measurements; the caller re-reads `uiStats()`. */
export function subscribeUi(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function uiVersion(): number {
  return version
}
