/**
 * Aggregation for the "who is using the machine" table.
 *
 * Everything here is pure: the panel keeps the raw samples and the plugin list,
 * and these helpers turn them into 15-minute averages, sparkline series and the
 * list of programs that have exited. Keeping the arithmetic out of the JSX makes
 * it testable without a DOM.
 */
import { HISTORY_MS, type PluginInfo, type ProgramMetric, type Sample } from '../contracts.js'

/** A row's CPU column averages this far back. */
export const WINDOW_MS = 15 * 60_000

/** How many points one sparkline gets, regardless of how many samples fit. */
export const SPARK_POINTS = 48

/** The panel keeps at most this many exited programs in memory. */
export const EXITED_LIMIT = 50

export interface Stats {
  /** Time-weighted mean over the window; null when no sample carried a value. */
  avg: number | null
  /** Downsampled series for the sparkline. */
  points: number[]
}

/** Average neighbouring samples down to at most `max` points. */
export function downsample(values: number[], max = SPARK_POINTS): number[] {
  if (values.length <= max) return values.slice()
  const bucket = values.length / max
  const out: number[] = []
  for (let i = 0; i < max; i += 1) {
    const from = Math.floor(i * bucket)
    const to = Math.max(from + 1, Math.floor((i + 1) * bucket))
    let sum = 0
    let count = 0
    for (let j = from; j < to && j < values.length; j += 1) {
      sum += values[j]!
      count += 1
    }
    out.push(count > 0 ? sum / count : 0)
  }
  return out
}

/**
 * Time-weighted statistics of one value over the last `windowMs`.
 *
 * Samples without a value (a paused profiler, a program that had not started
 * yet) are skipped rather than counted as zero, so a pause does not drag the
 * average down.
 */
export function windowStats(
  samples: Sample[],
  valueOf: (sample: Sample) => number | undefined,
  windowMs = WINDOW_MS,
): Stats {
  const end = samples.length > 0 ? samples[samples.length - 1]!.time : 0
  const start = end - windowMs
  let weight = 0
  let sum = 0
  const values: number[] = []
  for (const sample of samples) {
    if (sample.time < start) continue
    const value = valueOf(sample)
    if (value === undefined || !Number.isFinite(value)) continue
    const w = Math.max(1, sample.intervalMs)
    values.push(value)
    sum += value * w
    weight += w
  }
  return { avg: weight > 0 ? sum / weight : null, points: downsample(values) }
}

/** CPU share of the machine held by one V8 owner (plugin id, `core`, `runtime`). */
export function ownerCpu(sample: Sample, id: string): number | undefined {
  if (sample.attribution.state !== 'running') return undefined
  const owner = sample.attribution.owners.find((entry) => entry.id === id)
  if (!owner) return undefined
  const span = sample.attribution.windowMs
  if (span <= 0 || sample.cores <= 0) return undefined
  // cpuMs is CPU time inside the sampling window; divide by the window and the
  // core count to land in the same "share of the whole machine" unit as programs.
  return (owner.cpuMs / span / sample.cores) * 100
}

/** CPU share of the machine taken by one program row. */
export function programCpu(sample: Sample, id: string): number | undefined {
  return sample.programs.find((program) => program.id === id)?.cpu
}

export interface PluginRow {
  plugin: PluginInfo
  stats: Stats
  /** Processes attributed to this plugin's install directory, in the last sample. */
  processes: number
}

/** One row per profile plugin, including the ones with no measurable usage. */
export function pluginRows(
  samples: Sample[],
  plugins: PluginInfo[],
  idleCpu: number | null = null,
): PluginRow[] {
  const latest = samples.length > 0 ? samples[samples.length - 1]! : null
  return plugins.map((plugin) => {
    const processes = latest
      ? latest.programs
          .filter((program) => program.plugin?.id === plugin.id)
          .reduce((sum, program) => sum + program.processes, 0)
      : 0
    const stats = windowStats(samples, (sample) => ownerCpu(sample, plugin.id))
    // A plugin the profiler never caught is idle, not unknown: when attribution
    // was running the whole window, show 0 instead of a dash.
    if (stats.avg === null && idleCpu !== null) stats.avg = idleCpu
    return { plugin, stats, processes }
  })
}

/** A program that has left the process tree, kept for a while in memory. */
export interface ExitedProgram extends ProgramMetric {
  /** When it was last seen, epoch ms. */
  ended: number
}

/**
 * Diff two samples and keep the programs that disappeared.
 *
 * A sample with an empty program list means the DSH tree could not be read, not
 * that every program exited, so that case leaves the list untouched.
 */
export function diffExited(
  previous: Sample | null,
  next: Sample,
  existing: ExitedProgram[],
  windowMs = HISTORY_MS,
): ExitedProgram[] {
  const kept = existing.filter((entry) => next.time - entry.ended <= windowMs)
  if (!previous || previous.programs.length === 0 || next.programs.length === 0) return kept
  const live = new Set(next.programs.map((program) => program.id))
  const gone = previous.programs.filter((program) => !live.has(program.id))
  if (gone.length === 0) return kept
  const fresh: ExitedProgram[] = gone.map((program) => ({ ...program, ended: next.time }))
  return [...fresh, ...kept].slice(0, EXITED_LIMIT)
}
