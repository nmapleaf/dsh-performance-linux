/** Shared vocabulary of the plugin, used by both the host and the client bundle. */

export const API_PATH = '/api/dsh-performance-linux'
export const PANEL = 'performance-linux'
export const NS = 'performance-linux'

/** How far the sparkline history reaches. */
export const HISTORY_MS = 3_600_000

/** Sampling cadence: while the panel is closed, while it is open, after a failure. */
export const CADENCE = {
  idle: 3000,
  page: 2000,
  failed: 15000,
} as const

/** `getconf CLK_TCK` on this platform; /proc/<pid>/stat times are in these ticks. */
export const TICK_HZ = 100

export type Group = 'host' | 'tools'

export type Kind = 'host' | 'mcp' | 'agent' | 'command' | 'git' | 'wrapper' | 'other'

/** One process inside the DSH tree. */
export interface ProcInfo {
  pid: number
  ppid: number
  name: string
  state: string
  threads: number
  /** utime + stime, in clock ticks. */
  ticks: number
  /** Epoch ms. */
  started: number
  rssKb: number
  exe: string | null
  argv: string[]
}

/** One raw read of the process table and machine counters. */
export interface RawSample {
  time: number
  mono: number
  intervalMs: number
  cores: number
  cpuTotal: number
  cpuIdle: number
  memTotalKb: number
  memAvailableKb: number
  tree: ProcInfo[]
  programRoots: number[]
  totalProcesses: number
  scanMs: number
}

/** A started program: the host itself, or one of its child process trees. */
export interface ProgramMetric {
  id: string
  name: string
  kind: Kind
  group: Group
  /** % of the whole machine's CPU capacity. */
  cpu: number
  memory: number
  processes: number
  pids: number[]
  started: number
  plugin?: PluginInfo
  /** Redacted command line. */
  command?: string
}

/** One plugin (or the core) in the CPU breakdown. */
export interface AttrOwner {
  id: string
  label: string
  /** CPU milliseconds spent in this owner over the window. */
  cpuMs: number
}

export interface Attribution {
  state: 'running' | 'paused' | 'unavailable'
  windowMs: number
  owners: AttrOwner[]
  heapUsedMb?: number
  error?: string
}

export interface Sample {
  time: number
  intervalMs: number
  cores: number
  /** DSH tree CPU, % of the whole machine. */
  cpu: number
  /** DSH tree resident memory, kB. */
  memory: number
  system: { cpu: number; used: number; total: number }
  programs: ProgramMetric[]
  attribution: Attribution
  collector: { scanMs: number; processCount: number }
  unavailable?: string
}

export interface PluginInfo {
  id: string
  label: string
  version: string
}

/** Proportional set size, summed over the requested processes. */
export interface PssResult {
  pssKb: number
  counted: number
}

export type ApiRequest =
  | { action: 'sample' }
  | { action: 'plugins' }
  | { action: 'profiling'; enabled: boolean }
  | { action: 'pss'; pids: number[] }
