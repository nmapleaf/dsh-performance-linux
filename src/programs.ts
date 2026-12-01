/**
 * Turning child process trees into programs.
 *
 * DSH starts a tool as `npm exec <package>` / `sh -c …`, which then becomes one
 * or more `node` processes. Those layers are one program to the person reading
 * the panel, so a program is named after the package it runs, not after the pid
 * at the top of the tree. Several instances of the same MCP server are merged.
 */
import { basename } from 'node:path'
import type { Kind, PluginInfo, ProcInfo, ProgramMetric } from './contracts.js'
import type { PluginCatalog } from './catalog.js'
import { displayCommand, redactText } from './redact.js'

const MCP_MARKERS = /\bmcp\b|mcp-server|modelcontextprotocol/i
const AGENT_MARKERS = /app-server|\bacp\b|acp-server/i
const SHELLS = new Set(['sh', 'bash', 'dash', 'zsh'])
const WRAPPERS = new Set(['npm', 'npx', 'pnpm', 'yarn', 'corepack'])
const GENERIC = new Set(['mcp', 'server', 'main', 'index'])

function base(path: string | null): string | null {
  if (!path) return null
  return basename(path) || null
}

/** `@scope/name@1.2.3` → `@scope/name`; `12306-mcp` → `12306-mcp`. */
export function stripVersion(spec: string): string {
  const at = spec.startsWith('@') ? spec.indexOf('@', 1) : spec.indexOf('@')
  return at > 0 ? spec.slice(0, at) : spec
}

function shortName(spec: string): string {
  const clean = stripVersion(spec)
  const last = clean.split('/').pop() ?? clean
  // `@playwright/mcp` would collapse to `mcp`; keep the scope in that case.
  return last.length > 3 && !GENERIC.has(last.toLowerCase()) ? last : clean
}

/** Find the package behind `npm exec` style launches, including title-style argv. */
function findSpec(members: ProcInfo[]): string | null {
  for (const proc of members) {
    const argv = proc.argv
    const execAt = argv.indexOf('exec')
    if (execAt >= 0) {
      const candidate = argv[execAt + 1]
      if (candidate && !candidate.startsWith('-')) return candidate
    }
    for (const token of argv) {
      const match = /\b(?:npm|npx|pnpm)\s+(?:exec|dlx)\s+(@?[\w./@-]+)/.exec(token)
      if (match?.[1]) return match[1]
    }
  }
  return null
}

function findShellCommand(members: ProcInfo[]): string | null {
  for (const proc of members) {
    const exe = base(proc.exe) ?? base(proc.argv[0] ?? null)
    if (!exe || !SHELLS.has(exe)) continue
    if (proc.argv[1] === '-c' && proc.argv[2]) return proc.argv[2]
  }
  return null
}

/** The plugin an executable or file of this tree lives in, if any. */
function findPlugin(members: ProcInfo[], catalog: PluginCatalog): PluginInfo | undefined {
  for (const proc of members) {
    for (const path of [proc.exe, ...proc.argv]) {
      if (!path || !path.startsWith('/')) continue
      const hit = catalog.match(path)
      if (hit) return hit
    }
  }
  return undefined
}

/** Name a script-running `node` process after its package directory. */
function scriptName(members: ProcInfo[]): string | null {
  for (const proc of members) {
    for (const token of proc.argv) {
      if (!/\.(?:js|mjs|cjs)$/.test(token)) continue
      const packaged = /node_modules\/((?:@[^/]+\/)?[^/]+)\//.exec(token)
      if (packaged?.[1]) return packaged[1]
      const file = base(token)
      if (file) return file.replace(/\.(?:js|mjs|cjs)$/, '')
    }
  }
  return null
}

/** Name and classify one program tree. */
export function describe(root: ProcInfo, members: ProcInfo[], catalog: PluginCatalog): ProgramMetric {
  const spec = findSpec(members)
  const shell = findShellCommand(members)
  const joined = members.map((proc) => proc.argv.join(' ')).join(' ')
  const exe = base(root.exe) ?? base(root.argv[0] ?? null) ?? root.name
  const plugin = findPlugin(members, catalog)

  let kind: Kind = 'other'
  if (spec && MCP_MARKERS.test(spec)) kind = 'mcp'
  else if (MCP_MARKERS.test(joined)) kind = 'mcp'
  else if (AGENT_MARKERS.test(joined)) kind = 'agent'
  else if (shell) kind = /\bgit\b/.test(shell) ? 'git' : 'command'
  else if (exe === 'git') kind = 'git'
  else if (WRAPPERS.has(exe) || SHELLS.has(exe)) kind = 'wrapper'

  let name: string
  if (kind === 'mcp') name = spec ? shortName(spec) : exe
  else if (kind === 'agent') name = /app-server/.test(joined) ? 'Codex app-server' : `${exe} ACP`
  else if (kind === 'command' && shell) name = shortCommand(shell)
  else if (kind === 'git') name = 'git'
  else name = scriptName(members) ?? exe

  const command = displayCommand(root.argv)

  return {
    id: `p${root.pid}`,
    name,
    kind,
    group: 'tools',
    cpu: 0,
    memory: 0,
    processes: members.length,
    pids: members.map((proc) => proc.pid),
    started: root.started,
    plugin,
    command: command.length > 0 ? command : undefined,
  }
}

function shortCommand(command: string): string {
  const clean = redactText(command).replace(/\s+/g, ' ').trim()
  return clean.length > 60 ? `${clean.slice(0, 59)}…` : clean
}

/** Direct children of the host become programs; the host itself is a program too. */
export function planPrograms(tree: ProcInfo[], roots: number[], catalog: PluginCatalog, hostPid: number): ProgramMetric[] {
  const children = new Map<number, ProcInfo[]>()
  for (const proc of tree) {
    if (proc.pid === hostPid) continue
    const list = children.get(proc.ppid)
    if (list) list.push(proc)
    else children.set(proc.ppid, [proc])
  }
  const byPid = new Map(tree.map((proc) => [proc.pid, proc]))
  const programs: ProgramMetric[] = []

  const host = byPid.get(hostPid)
  if (host) {
    programs.push({
      id: 'host',
      name: 'DSH 宿主',
      kind: 'host',
      group: 'host',
      cpu: 0,
      memory: 0,
      processes: 1,
      pids: [host.pid],
      started: host.started,
      command: displayCommand(host.argv),
    })
  }

  for (const rootPid of roots) {
    const root = byPid.get(rootPid)
    if (!root) continue
    const members: ProcInfo[] = []
    const queue = [root]
    while (queue.length > 0) {
      const next = queue.shift()!
      members.push(next)
      for (const child of children.get(next.pid) ?? []) queue.push(child)
    }
    programs.push(describe(root, members, catalog))
  }
  return mergeByProgram(programs)
}

/** One row per distinct program; several MCP instances collapse into one. */
function mergeByProgram(programs: ProgramMetric[]): ProgramMetric[] {
  const merged = new Map<string, ProgramMetric>()
  for (const program of programs) {
    const key = program.kind === 'host' ? 'host' : `${program.kind}|${program.name}|${program.plugin?.id ?? ''}`
    const existing = merged.get(key)
    if (!existing) {
      merged.set(key, { ...program, pids: [...program.pids] })
      continue
    }
    existing.processes += program.processes
    existing.pids.push(...program.pids)
    existing.started = Math.min(existing.started, program.started)
    existing.command ??= program.command
  }
  return [...merged.values()]
}
