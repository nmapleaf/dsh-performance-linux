/**
 * Dev probe: print two samples so the numbers can be checked against `top`
 * and the program grouping can be eyeballed without the GUI.
 *
 * Usage: tsx scripts/sample.ts [rootPid]
 */
import { PluginCatalog } from '../src/catalog.js'
import { Collector } from '../src/collector.js'
import { HostProfiler } from '../src/profiler.js'
import type { Sample } from '../src/contracts.js'

function summarize(sample: Sample): unknown {
  return {
    time: new Date(sample.time).toISOString(),
    intervalMs: sample.intervalMs,
    cores: sample.cores,
    cpu: sample.cpu,
    memoryMb: Math.round(sample.memory / 1024),
    system: {
      cpu: sample.system.cpu,
      usedGb: Math.round((sample.system.used / 1024 / 1024) * 10) / 10,
      totalGb: Math.round((sample.system.total / 1024 / 1024) * 10) / 10,
    },
    scanMs: sample.collector.scanMs,
    processCount: sample.collector.processCount,
    programs: sample.programs.map((program) => ({
      name: program.name,
      kind: program.kind,
      group: program.group,
      cpu: program.cpu,
      memoryMb: Math.round(program.memory / 1024),
      processes: program.processes,
      plugin: program.plugin?.label,
      command: program.command,
    })),
    attribution: sample.attribution,
    unavailable: sample.unavailable,
  }
}

const rootArg = process.argv[2]
const rootPid = rootArg ? Number(rootArg) : undefined
const catalog = new PluginCatalog()
const profiler = new HostProfiler(catalog)
await profiler.start()
const collector = new Collector({ catalog, profiler, rootPid })
const first = await collector.sample()
await new Promise((resolve) => setTimeout(resolve, 2000))
const second = await collector.sample()

process.stdout.write(
  `${JSON.stringify(
    {
      rootPid: collector.pid,
      profile: catalog.dir,
      pluginCount: catalog.list().length,
      first: summarize(first),
      second: summarize(second),
    },
    null,
    2,
  )}\n`,
)
profiler.dispose()
