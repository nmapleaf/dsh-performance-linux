/**
 * The plugin directory of one DSH profile, read from its `package.json`.
 *
 * A plugin is identified by the directory it was installed into: any executable
 * or file inside that directory is attributed to it. DSH's own packages are not
 * plugins and are reported as the core instead.
 */
import { existsSync, readFileSync, readdirSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { PluginInfo } from './contracts.js'

interface ProfileManifest {
  dsh?: { profile?: { bundles?: unknown } }
}

interface PackageManifest {
  name?: string
  version?: string
}

const CACHE_MS = 60_000

/** Locate the profile this plugin runs in. */
export function findProfileDir(): string {
  const fromEnv = process.env.DSH_PROFILE_DIR
  if (fromEnv && isProfile(fromEnv)) return fromEnv
  // Installed layout: <profile>/node_modules/<pkg>/lib/host.js
  try {
    const candidate = fileURLToPath(new URL('../../../', import.meta.url))
    if (isProfile(candidate)) return candidate
  } catch {
    // fall through
  }
  // A linked install resolves back to the checkout, so the path above misses the
  // profile. Ask each profile which one links this very package instead; the one
  // that does is the profile we were loaded from.
  const linked = linkedProfile()
  if (linked) return linked
  // Last resort: dsh started from inside a profile directory.
  let dir = process.cwd()
  for (let depth = 0; depth < 4; depth += 1) {
    if (isProfile(dir)) return dir
    const parent = dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  return process.cwd()
}

function isProfile(dir: string): boolean {
  const manifest = readJson<ProfileManifest>(join(dir, 'package.json'))
  return Array.isArray(manifest?.dsh?.profile?.bundles)
}

/** The package this file belongs to, resolved through the (possibly linked) path. */
function ownPackage(): { name: string; root: string } | null {
  let dir = dirname(fileURLToPath(import.meta.url))
  for (let depth = 0; depth < 4; depth += 1) {
    const pkg = readJson<PackageManifest>(join(dir, 'package.json'))
    if (typeof pkg?.name === 'string' && pkg.name) return { name: pkg.name, root: dir }
    const parent = dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  return null
}

/** The first profile under $DSH_HOME/profiles that links this package. */
function linkedProfile(): string | null {
  const own = ownPackage()
  if (!own) return null
  const home = process.env.DSH_HOME ?? join(homedir(), '.dsh')
  const root = join(home, 'profiles')
  let names: string[]
  try {
    names = readdirSync(root)
  } catch {
    return null
  }
  let ownRoot = own.root
  try {
    ownRoot = realpathSync(own.root)
  } catch {
    // keep the unresolved path
  }
  for (const name of names) {
    const dir = join(root, name)
    if (!isProfile(dir)) continue
    try {
      if (realpathSync(join(dir, 'node_modules', own.name)) === ownRoot) return dir
    } catch {
      // not installed in this profile
    }
  }
  return null
}

function readJson<T>(path: string): T | null {
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as T
  } catch {
    return null
  }
}

function labelOf(root: string, fallback: string): string {
  for (const file of ['zh.json', 'zh-CN.json', 'en.json']) {
    const locale = readJson<{ meta?: { title?: unknown } }>(join(root, 'locale', file))
    const title = locale?.meta?.title
    if (typeof title === 'string' && title.trim()) return title.trim()
  }
  return fallback
}

/** Plugin directory lookup with a one-minute cache. */
export class PluginCatalog {
  private entries: PluginInfo[] = []
  private roots: Array<{ dir: string; entry: PluginInfo }> = []
  private loadedAt = 0
  private readonly profileDir: string

  constructor(profileDir = findProfileDir()) {
    this.profileDir = profileDir
  }

  list(): PluginInfo[] {
    if (Date.now() - this.loadedAt < CACHE_MS && this.loadedAt > 0) return this.entries
    this.load()
    return this.entries
  }

  /** The plugin whose install directory contains `path`, if any. */
  match(path: string | null | undefined): PluginInfo | null {
    if (!path) return null
    this.list()
    // Command lines name the symlink under node_modules, install roots are
    // realpath'd, so try the resolved path as well.
    const candidates = [path]
    if (path.startsWith('/')) {
      try {
        candidates.push(realpathSync(path))
      } catch {
        // the file may already be gone
      }
    }
    for (const name of candidates) {
      for (const candidate of this.roots) {
        if (name === candidate.dir || name.startsWith(candidate.dir + sep)) return candidate.entry
      }
    }
    return null
  }

  get dir(): string {
    return this.profileDir
  }

  private load(): void {
    this.loadedAt = Date.now()
    const manifest = readJson<ProfileManifest>(join(this.profileDir, 'package.json'))
    const bundles = manifest?.dsh?.profile?.bundles
    const entries: PluginInfo[] = []
    const roots: Array<{ dir: string; entry: PluginInfo }> = []
    if (!Array.isArray(bundles)) {
      this.entries = entries
      this.roots = roots
      return
    }
    for (const raw of bundles) {
      if (typeof raw !== 'string') continue
      const id = raw.replace(/@[^/]+$/, '')
      if (id.startsWith('@deepseek-ai/')) continue
      const moduleDir = join(this.profileDir, 'node_modules', id)
      if (!existsSync(moduleDir)) continue
      let dir = moduleDir
      try {
        dir = realpathSync(moduleDir)
      } catch {
        // keep the unresolved path
      }
      const pkg = readJson<PackageManifest>(join(dir, 'package.json'))
      const entry: PluginInfo = {
        id,
        label: labelOf(dir, pkg?.name ?? id),
        version: typeof pkg?.version === 'string' ? pkg.version : '',
      }
      entries.push(entry)
      roots.push({ dir, entry })
    }
    entries.sort((a, b) => a.label.localeCompare(b.label))
    this.entries = entries
    this.roots = roots
  }
}
