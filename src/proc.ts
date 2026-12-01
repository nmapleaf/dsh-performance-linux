/**
 * Reading the Linux process table and machine counters from `/proc`.
 *
 * Everything here is one pass over `/proc` plus a handful of small files per
 * process in the tree: no child process, no native addon, no elevated access.
 */
import { readFileSync, readdirSync, readlinkSync } from 'node:fs'
import { cpus } from 'node:os'
import { TICK_HZ, type ProcInfo, type RawSample } from './contracts.js'

const PROC = '/proc'

function readText(path: string): string | null {
  try {
    return readFileSync(path, 'utf8')
  } catch {
    return null
  }
}

let cachedBtime: number | null = null

/** Wall-clock time of boot, epoch ms (`btime` never changes after boot). */
export function bootTimeMs(): number {
  if (cachedBtime !== null) return cachedBtime
  const stat = readText(`${PROC}/stat`) ?? ''
  const match = /^btime\s+(\d+)$/m.exec(stat)
  // A failed read must not freeze a wrong boot time for the whole process.
  if (!match) return Date.now()
  cachedBtime = Number(match[1]) * 1000
  return cachedBtime
}

export interface StatLine {
  pid: number
  name: string
  state: string
  ppid: number
  /** utime + stime in clock ticks. */
  ticks: number
  startTicks: number
  threads: number
}

/** Parse one `/proc/<pid>/stat` line. The `comm` field may contain spaces and parentheses. */
export function parseStat(pid: number, text: string): StatLine | null {
  const open = text.indexOf('(')
  const close = text.lastIndexOf(')')
  if (open < 0 || close < open) return null
  const name = text.slice(open + 1, close)
  const fields = text.slice(close + 2).split(' ')
  const num = (index: number): number => Number(fields[index] ?? 0)
  return {
    pid,
    name,
    state: fields[0] ?? '?',
    ppid: num(1),
    ticks: num(11) + num(12),
    startTicks: num(19),
    threads: num(17),
  }
}

export interface SystemCounters {
  cpuTotal: number
  cpuIdle: number
  memTotalKb: number
  memAvailableKb: number
}

/** Machine-wide CPU jiffies and memory from `/proc/stat` and `/proc/meminfo`. */
export function readSystem(): SystemCounters {
  const stat = readText(`${PROC}/stat`) ?? ''
  const cpu = /^cpu\s+(.+)$/m.exec(stat)
  let cpuTotal = 0
  let cpuIdle = 0
  if (cpu) {
    const fields = cpu[1]!.trim().split(/\s+/).map(Number)
    for (let i = 0; i < 8 && i < fields.length; i += 1) cpuTotal += fields[i] ?? 0
    cpuIdle = (fields[3] ?? 0) + (fields[4] ?? 0) // idle + iowait
  }
  const meminfo = readText(`${PROC}/meminfo`) ?? ''
  const memTotalKb = Number(/^MemTotal:\s+(\d+)/m.exec(meminfo)?.[1] ?? 0)
  const memAvailableKb = Number(/^MemAvailable:\s+(\d+)/m.exec(meminfo)?.[1] ?? 0)
  return { cpuTotal, cpuIdle, memTotalKb, memAvailableKb }
}

/** Scan every visible pid once (needed only for parent links). */
export function scanStats(): Map<number, StatLine> {
  const stats = new Map<number, StatLine>()
  let entries: string[]
  try {
    entries = readdirSync(PROC)
  } catch {
    return stats
  }
  for (const entry of entries) {
    if (entry.charCodeAt(0) < 48 || entry.charCodeAt(0) > 57) continue
    const pid = Number(entry)
    if (!Number.isInteger(pid)) continue
    const text = readText(`${PROC}/${pid}/stat`)
    if (!text) continue
    const line = parseStat(pid, text)
    if (line) stats.set(pid, line)
  }
  return stats
}

/** Full detail for a process inside the tree. */
export function readDetails(line: StatLine): ProcInfo {
  const base = `${PROC}/${line.pid}`
  const status = readText(`${base}/status`) ?? ''
  const rssKb = Number(/^VmRSS:\s+(\d+)/m.exec(status)?.[1] ?? 0)
  let exe: string | null = null
  try {
    exe = readlinkSync(`${base}/exe`)
  } catch {
    exe = null
  }
  const raw = readText(`${base}/cmdline`) ?? ''
  const argv = raw.split('\0').filter((part) => part.length > 0)
  return {
    pid: line.pid,
    ppid: line.ppid,
    name: line.name,
    state: line.state,
    threads: line.threads,
    ticks: line.ticks,
    started: bootTimeMs() + line.startTicks * (1000 / TICK_HZ),
    rssKb,
    exe,
    argv,
  }
}

/** Proportional set size: shared pages counted by their share, not in full. */
export function readPssKb(pid: number): number | null {
  const text = readText(`${PROC}/${pid}/smaps_rollup`)
  if (!text) return null
  const value = /^Pss:\s+(\d+)\s+kB$/m.exec(text)?.[1]
  return value ? Number(value) : null
}

/** Walk from `startPid` up while each parent still looks like the DSH app process. */
export function resolveRoot(startPid = process.pid): number {
  let pid = startPid
  for (let depth = 0; depth < 8; depth += 1) {
    const self = scanOne(pid)
    if (!self) break
    const parent = scanOne(self.ppid)
    if (!parent) break
    if (!looksLikeDsh(parent.pid)) break
    pid = parent.pid
  }
  return pid
}

function scanOne(pid: number): StatLine | null {
  const text = readText(`${PROC}/${pid}/stat`)
  return text ? parseStat(pid, text) : null
}

function looksLikeDsh(pid: number): boolean {
  const raw = readText(`${PROC}/${pid}/cmdline`)
  if (!raw) return false
  const argv = raw.split('\0').filter(Boolean)
  if (argv.length === 0) return false
  // `npm exec @deepseek-ai/dsh` names the package too; that wrapper is not the host.
  const base = argv[0]?.split('/').pop() ?? ''
  if (/^(?:npm|npx|pnpm|yarn|bunx?)$/i.test(base)) return false
  if (argv.some((arg) => /(?:^|\/)npm-cli\.js$/i.test(arg))) return false
  return argv.some((arg) => /\/bin\/dsh$/.test(arg) || /\/dsh\/lib\/bin\.js$/.test(arg))
}

/**
 * One raw pass: machine counters, the process table, and the DSH tree.
 * @param rootPid - DSH host process; defaults to `process.pid`.
 * @param previousMono - monotonic timestamp of the previous pass, for the interval.
 */
export function readRaw(rootPid = process.pid, previousMono = 0): RawSample {
  const startedAt = performance.now()
  const time = Date.now()
  const mono = performance.now()
  const system = readSystem()
  const stats = scanStats()
  const tree: ProcInfo[] = []
  const programRoots: number[] = []
  const seen = new Set<number>()
  const queue: Array<{ pid: number; parent: number }> = []

  const root = stats.get(rootPid) ?? null
  if (root) queue.push({ pid: root.pid, parent: root.ppid })
  for (const [pid, line] of stats) {
    if (line.ppid === rootPid && pid !== rootPid) programRoots.push(pid)
  }

  // Breadth-first over the tree so parent details are visited before children.
  const children = new Map<number, number[]>()
  for (const [pid, line] of stats) {
    if (pid === rootPid) continue
    const list = children.get(line.ppid)
    if (list) list.push(pid)
    else children.set(line.ppid, [pid])
  }

  while (queue.length > 0) {
    const next = queue.shift()!
    if (seen.has(next.pid)) continue
    seen.add(next.pid)
    const line = stats.get(next.pid)
    if (!line) continue
    tree.push(readDetails(line))
    for (const child of children.get(next.pid) ?? []) queue.push({ pid: child, parent: next.pid })
  }

  return {
    time,
    mono,
    intervalMs: previousMono > 0 ? Math.max(mono - previousMono, 1) : 0,
    cores: cpus().length || 1,
    cpuTotal: system.cpuTotal,
    cpuIdle: system.cpuIdle,
    memTotalKb: system.memTotalKb,
    memAvailableKb: system.memAvailableKb,
    tree,
    programRoots,
    totalProcesses: stats.size,
    scanMs: performance.now() - startedAt,
  }
}
