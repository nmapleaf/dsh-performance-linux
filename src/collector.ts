/**
 * Turning two raw reads into one sample in the units the panel shows.
 *
 * CPU is a share of the whole machine (ticks over the interval, divided by the
 * logical core count), memory is resident kB, and both are summed over the DSH
 * process tree.
 */
import type { Attribution, ProcInfo, ProgramMetric, Sample } from './contracts.js'
import { TICK_HZ } from './contracts.js'
import type { PluginCatalog } from './catalog.js'
import type { HostProfiler } from './profiler.js'
import { readRaw, resolveRoot } from './proc.js'
import { planPrograms } from './programs.js'

export interface CollectorOptions {
  catalog: PluginCatalog
  profiler?: HostProfiler
  rootPid?: number
}

function round(value: number, digits = 2): number {
  const factor = 10 ** digits
  return Math.round(value * factor) / factor
}

export class Collector {
  private previous = new Map<number, ProcInfo>()
  private previousSystem: { cpuTotal: number; cpuIdle: number } | null = null
  private previousMono = 0
  private readonly rootPid: number

  constructor(private readonly options: CollectorOptions) {
    this.rootPid = options.rootPid ?? resolveRoot(process.pid)
  }

  /** The host process every sample is rooted at. */
  get pid(): number {
    return this.rootPid
  }

  async sample(): Promise<Sample> {
    const raw = readRaw(this.rootPid, this.previousMono)
    const interval = raw.intervalMs > 0 ? raw.intervalMs : 1000
    const cores = raw.cores
    const attribution: Attribution = this.options.profiler
      ? await this.options.profiler.take(interval)
      : { state: 'unavailable', windowMs: interval, owners: [], error: '未启用采样' }
    const tree = raw.tree

    if (tree.length === 0) {
      // Keep the clock moving so the next real sample is not one huge window.
      this.previousMono = raw.mono
      this.previousSystem = { cpuTotal: raw.cpuTotal, cpuIdle: raw.cpuIdle }
      return {
        time: raw.time,
        intervalMs: interval,
        cores,
        cpu: 0,
        memory: 0,
        system: this.system(raw),
        programs: [],
        attribution,
        collector: { scanMs: round(raw.scanMs, 1), processCount: 0 },
        unavailable: '未找到 DSH 进程，可能已经退出',
      }
    }

    const byPid = new Map(tree.map((proc) => [proc.pid, proc]))
    const cpuOf = (proc: ProcInfo): number => {
      const before = this.previous.get(proc.pid)
      if (!before || before.started !== proc.started) return 0
      const ticks = Math.max(0, proc.ticks - before.ticks)
      const ms = (ticks / TICK_HZ) * 1000
      return (ms / interval / cores) * 100
    }

    const programs: ProgramMetric[] = planPrograms(tree, raw.programRoots, this.options.catalog, this.rootPid)
    for (const program of programs) {
      let cpu = 0
      let memory = 0
      let started = Number.POSITIVE_INFINITY
      for (const pid of program.pids) {
        const proc = byPid.get(pid)
        if (!proc) continue
        cpu += cpuOf(proc)
        memory += proc.rssKb
        started = Math.min(started, proc.started)
      }
      program.cpu = round(cpu)
      program.memory = memory
      program.started = Number.isFinite(started) ? started : program.started
    }

    let cpu = 0
    let memory = 0
    for (const proc of tree) {
      cpu += cpuOf(proc)
      memory += proc.rssKb
    }

    const sample: Sample = {
      time: raw.time,
      intervalMs: Math.round(interval),
      cores,
      cpu: round(cpu),
      memory,
      system: this.system(raw),
      programs: programs.sort((a, b) => b.cpu - a.cpu || b.memory - a.memory),
      attribution,
      collector: { scanMs: round(raw.scanMs, 1), processCount: raw.totalProcesses },
    }

    this.previous = new Map(tree.map((proc) => [proc.pid, proc]))
    this.previousSystem = { cpuTotal: raw.cpuTotal, cpuIdle: raw.cpuIdle }
    this.previousMono = raw.mono
    return sample
  }

  private system(raw: ReturnType<typeof readRaw>): Sample['system'] {
    const before = this.previousSystem
    let cpu = 0
    if (before) {
      const total = raw.cpuTotal - before.cpuTotal
      const idle = raw.cpuIdle - before.cpuIdle
      cpu = total > 0 ? Math.max(0, Math.min(100, ((total - idle) / total) * 100)) : 0
    }
    return {
      cpu: round(cpu),
      used: Math.max(0, raw.memTotalKb - raw.memAvailableKb),
      total: raw.memTotalKb,
    }
  }
}
