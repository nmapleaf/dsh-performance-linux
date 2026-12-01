/**
 * The panel page: verdict, headline numbers, the layered occupancy table, CPU
 * attribution and a detail drawer. Everything it shows comes from the last
 * sample plus the sample history; the page owns no measurement code.
 *
 * The occupancy table is split the way a desktop build would be, but only where
 * the split is real: the web GUI has no renderer or GPU process of its own, so
 * those two rows say what can and cannot be measured instead of inventing a
 * number.
 */
import * as React from 'react'
import {
  PANEL,
  type Attribution,
  type Kind,
  type PluginInfo,
  type ProgramMetric,
  type PssResult,
  type Sample,
} from '../contracts.js'
import { ago, bytes, clock, duration, percent, round } from './format.js'
import { CloseIcon, PulseIcon } from './icons.js'
import { nav } from './nav.js'
import { ownerCpu, pluginRows, programCpu, windowStats, type ExitedProgram } from './occupancy.js'
import { post, store, type Snapshot } from './store.js'
import { startResponsiveness, subscribeUi, uiStats, type UiStats } from './responsiveness.js'

const KIND_LABEL: Record<Kind, string> = {
  host: '宿主',
  mcp: 'MCP',
  agent: 'Agent',
  command: '命令',
  git: 'git',
  wrapper: '包装',
  other: '其他',
}

type SortKey = 'cpu' | 'memory'

function Spark({ values, peak }: { values: number[]; peak?: number }): React.ReactElement {
  const width = 240
  const height = 34
  if (values.length < 2) {
    return <svg className="dlp-spark" viewBox={`0 0 ${width} ${height}`} aria-hidden="true" />
  }
  const top = Math.max(peak ?? Math.max(...values), 0.0001)
  const step = width / (values.length - 1)
  const points = values.map((value, index) => {
    const x = index * step
    const y = height - Math.min(1, value / top) * height
    return `${x.toFixed(1)},${y.toFixed(1)}`
  })
  const line = points.join(' ')
  return (
    <svg className="dlp-spark" viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" aria-hidden="true">
      <polygon className="dlp-spark-fill" points={`0,${height} ${line} ${width},${height}`} />
      <polyline className="dlp-spark-line" points={line} />
    </svg>
  )
}

function SparkCell({ values }: { values: number[] }): React.ReactElement {
  if (values.length < 2) return <div className="dlp-occ-spark dlp-muted">—</div>
  return (
    <div className="dlp-occ-spark">
      <Spark values={values} />
    </div>
  )
}

function Card({
  label,
  value,
  hint,
  children,
}: {
  label: string
  value: string
  hint?: string
  children?: React.ReactNode
}): React.ReactElement {
  return (
    <div className="dlp-card">
      <div className="dlp-card-label">{label}</div>
      <div className="dlp-card-value">{value}</div>
      {hint ? <div className="dlp-card-hint">{hint}</div> : null}
      {children ? <div className="dlp-card-spark">{children}</div> : null}
    </div>
  )
}

function Verdict({ sample }: { sample: Sample }): React.ReactElement {
  if (sample.unavailable) return <p className="dlp-verdict">{sample.unavailable}</p>
  const total = sample.system.total
  const usedShare = total > 0 ? (sample.system.used / total) * 100 : 0
  const coresUsed = (sample.cpu / 100) * sample.cores
  const top = sample.programs.find((program) => program.id !== 'host') ?? sample.programs[0]
  const topName = top && top.name.length > 44 ? `${top.name.slice(0, 44)}…` : top?.name
  return (
    <p className="dlp-verdict">
      DSH 现在占整机 <strong>{percent(sample.cpu, 2)}</strong> 的 CPU（{sample.cores} 核里约{' '}
      {round(coresUsed, 2)} 核）、<strong>{bytes(sample.memory)}</strong> 内存；整机 CPU{' '}
      <strong>{percent(sample.system.cpu)}</strong>、内存已用 <strong>{percent(usedShare)}</strong>
      （{bytes(sample.system.used)} / {bytes(total)}）。
      {top ? (
        <>
          {' '}
          占用最多的是 <strong>{topName}</strong>（{bytes(top.memory)}，{top.processes} 个进程）。
        </>
      ) : null}
    </p>
  )
}

function AttributionBlock({
  attribution,
  busy,
  onToggle,
}: {
  attribution: Attribution
  busy: boolean
  onToggle: () => void
}): React.ReactElement {
  const sampled = attribution.owners.reduce((sum, owner) => sum + owner.cpuMs, 0)
  const rows = attribution.owners
    .map((owner) => ({
      id: owner.id,
      label: owner.label,
      ms: owner.cpuMs,
      share: sampled > 0 ? (owner.cpuMs / sampled) * 100 : 0,
    }))
    .sort((a, b) => b.ms - a.ms)

  return (
    <>
      <div className="dlp-section-title">
        <span>
          CPU 归因 <span className="dlp-section-note">宿主内 JS 采样 · {attribution.state === 'running' ? '运行中' : attribution.state === 'paused' ? '已暂停' : '不可用'}</span>
        </span>
        <button type="button" className="dlp-btn" onClick={onToggle} disabled={busy}>
          {attribution.state === 'running' ? '暂停归因' : '继续归因'}
        </button>
      </div>
      {attribution.state === 'unavailable' ? (
        <div className="dlp-alert">{attribution.error ?? 'V8 采样不可用'}</div>
      ) : rows.length === 0 ? (
        <div className="dlp-details">这一区间还没有采样结果，下一个区间再看。</div>
      ) : (
        <div className="dlp-attr-list">
          {rows.map((row) => (
            <div className="dlp-attr-row" key={row.id}>
              <span className="dlp-attr-label" title={row.label}>
                {row.label}
              </span>
              <span className="dlp-bar-track">
                <span className="dlp-bar-fill" style={{ width: `${Math.max(1, row.share)}%` }} />
              </span>
              <span className="dlp-attr-value">
                {percent(row.share)} · {row.ms} ms
              </span>
            </div>
          ))}
          <div className="dlp-details" style={{ border: 0, padding: 0, background: 'transparent' }}>
            百分比是采样窗口 <span className="dlp-mono">{duration(attribution.windowMs)}</span> 内 JS 执行时间的份额，
            不是整机 CPU 占比；空闲时几乎全落在「运行时与其他」。
          </div>
        </div>
      )}
    </>
  )
}

function Drawer({
  program,
  onClose,
}: {
  program: ProgramMetric
  onClose: () => void
}): React.ReactElement {
  const [pss, setPss] = React.useState<PssResult | null>(null)
  React.useEffect(() => {
    let alive = true
    setPss(null)
    post<PssResult>({ action: 'pss', pids: program.pids })
      .then((value) => {
        if (alive) setPss(value)
      })
      .catch(() => {
        // an older host build has no such action; hide the row instead
      })
    return () => {
      alive = false
    }
  }, [program.id, program.pids.join(',')])
  return (
    <aside className="dlp-drawer" role="dialog" aria-label={`${program.name} 详情`}>
      <div className="dlp-drawer-head">
        <h2 className="dlp-drawer-title">{program.name}</h2>
        <button type="button" className="dlp-drawer-close" onClick={onClose} aria-label="关闭详情">
          <CloseIcon />
        </button>
      </div>
      <dl className="dlp-facts">
        <dt>类型</dt>
        <dd>
          <span className="dlp-badge" data-kind={program.kind}>
            {KIND_LABEL[program.kind]}
          </span>
        </dd>
        <dt>插件</dt>
        <dd>{program.plugin ? `${program.plugin.label} ${program.plugin.version}` : '—'}</dd>
        <dt>CPU</dt>
        <dd>{percent(program.cpu, 2)}</dd>
        <dt>内存</dt>
        <dd>{bytes(program.memory)}</dd>
        {pss && pss.counted > 0 ? (
          <>
            <dt>PSS</dt>
            <dd>
              {bytes(pss.pssKb)}
              <span className="dlp-muted"> · 共享页按比例计入</span>
            </dd>
          </>
        ) : null}
        <dt>进程</dt>
        <dd>{program.processes} 个</dd>
        <dt>PID</dt>
        <dd className="dlp-mono">{program.pids.join(', ')}</dd>
        <dt>启动</dt>
        <dd>{new Date(program.started).toLocaleString('zh-CN', { hour12: false })}</dd>
      </dl>
      {program.command ? <div className="dlp-drawer-command">{program.command}</div> : null}
    </aside>
  )
}

function buildReport(sample: Sample, ui: UiStats, snapshot: Snapshot): string {
  const lines: string[] = []
  lines.push('# DSH 性能监控（Linux）', '')
  lines.push(`采集时间：${new Date(sample.time).toLocaleString('zh-CN', { hour12: false })}`)
  lines.push(`采样间隔：${sample.intervalMs} ms · 逻辑核：${sample.cores}`)
  lines.push('')
  lines.push('## 结论', '')
  lines.push(
    `- DSH CPU：${percent(sample.cpu, 2)}（${sample.cores} 核中约 ${round((sample.cpu / 100) * sample.cores, 2)} 核）`,
  )
  lines.push(`- DSH 内存：${bytes(sample.memory)}（常驻集，含共享库重复计入）`)
  lines.push(`- 整机 CPU：${percent(sample.system.cpu)}`)
  lines.push(`- 整机内存：${bytes(sample.system.used)} / ${bytes(sample.system.total)}`)
  lines.push(`- 进程：DSH 树 ${sample.programs.reduce((sum, row) => sum + row.processes, 0)} 个，全机 ${sample.collector.processCount} 个`)
  lines.push(`- 采集耗时：${sample.collector.scanMs} ms`)
  lines.push('')
  lines.push('## 谁在占用', '')
  lines.push('### DSH 各部分', '')
  if (ui.supported) {
    lines.push(`- 界面：浏览器内（这个标签页），长帧 ${ui.longFrames} 次，最差 ${Math.round(ui.worstFrameMs)} ms；Web 版没有可归属 DSH 的渲染进程，给不出 CPU%`)
  } else {
    lines.push('- 界面：浏览器内，此浏览器没有长帧观察器')
  }
  lines.push('- GPU：不可测，Web 页面读不到浏览器 GPU 占用')
  const host = sample.programs.find((program) => program.id === 'host')
  if (host) {
    lines.push(`- 后台宿主：${percent(host.cpu, 2)} · ${bytes(host.memory)} · ${host.processes} 个进程`)
  }
  if (sample.attribution.state === 'running' && sample.attribution.owners.length > 0) {
    const sampled = sample.attribution.owners.reduce((sum, owner) => sum + owner.cpuMs, 0)
    for (const owner of sample.attribution.owners) {
      const share = sampled > 0 ? (owner.cpuMs / sampled) * 100 : 0
      const machine = (owner.cpuMs / Math.max(1, sample.attribution.windowMs) / Math.max(1, sample.cores)) * 100
      lines.push(`- ${owner.label}：JS 份额 ${percent(share)} · 折合整机 ${percent(machine, 2)} · ${owner.cpuMs} ms`)
    }
  } else {
    lines.push(`- 归因：${sample.attribution.state}${sample.attribution.error ? `（${sample.attribution.error}）` : ''}`)
  }
  lines.push('')
  lines.push('### DSH 启动的程序', '')
  lines.push('| 程序 | 类型 | CPU | 内存 | 进程 | 插件 |')
  lines.push('| --- | --- | --- | --- | --- | --- |')
  for (const program of sample.programs.filter((row) => row.id !== 'host')) {
    lines.push(
      `| ${program.name} | ${KIND_LABEL[program.kind]} | ${percent(program.cpu, 2)} | ${bytes(program.memory)} | ${program.processes} | ${program.plugin?.label ?? '—'} |`,
    )
  }
  if (snapshot.exited.length > 0) {
    lines.push('')
    lines.push('### 已退出程序', '')
    for (const program of snapshot.exited) {
      lines.push(
        `- ${program.name}：存活 ${duration(Math.max(0, program.ended - program.started))}，${ago(program.ended)}退出`,
      )
    }
  }
  lines.push('')
  lines.push('## CPU 归因（宿主内 JS 采样）', '')
  if (sample.attribution.state === 'running' && sample.attribution.owners.length > 0) {
    const total = sample.attribution.owners.reduce((sum, owner) => sum + owner.cpuMs, 0)
    for (const owner of sample.attribution.owners) {
      const share = total > 0 ? (owner.cpuMs / total) * 100 : 0
      lines.push(`- ${owner.label}：${percent(share)}（${owner.cpuMs} ms）`)
    }
  } else {
    lines.push(`- 状态：${sample.attribution.state}${sample.attribution.error ? `（${sample.attribution.error}）` : ''}`)
  }
  return lines.join('\n')
}

function SectionRow({ title, note }: { title: string; note?: string }): React.ReactElement {
  return (
    <tr className="dlp-occ-section">
      <td colSpan={5}>
        {title}
        {note ? <span className="dlp-section-note"> · {note}</span> : null}
      </td>
    </tr>
  )
}

interface RowProps {
  name: string
  kind?: Kind
  tag?: string
  cpu: string
  memory: string
  series?: number[]
  note?: string
  sub?: string
  indent?: boolean
  selected?: boolean
  toggle?: { open: boolean; onToggle: () => void }
  onClick?: () => void
}

function Row({
  name,
  kind,
  tag,
  cpu,
  memory,
  series,
  note,
  sub,
  indent,
  selected,
  toggle,
  onClick,
}: RowProps): React.ReactElement {
  return (
    <tr
      className={onClick ? 'dlp-occ-row' : undefined}
      data-selected={selected ? 'true' : undefined}
      onClick={onClick}
    >
      <td>
        <div className="dlp-occ-name" data-indent={indent ? 'true' : undefined}>
          {toggle ? (
            <button
              type="button"
              className="dlp-occ-toggle"
              aria-expanded={toggle.open}
              onClick={(event) => {
                event.stopPropagation()
                toggle.onToggle()
              }}
            >
              <span className="dlp-occ-chevron" data-open={toggle.open}>
                ▸
              </span>
            </button>
          ) : indent ? (
            <span className="dlp-occ-rail" aria-hidden="true" />
          ) : null}
          {kind ? (
            <span className="dlp-badge" data-kind={kind}>
              {KIND_LABEL[kind]}
            </span>
          ) : null}
          {tag ? <span className="dlp-badge dlp-badge-soft">{tag}</span> : null}
          <span className="dlp-occ-text">
            <span className="dlp-occ-title" title={name}>
              {name}
            </span>
            {sub ? <span className="dlp-occ-sub">{sub}</span> : null}
          </span>
        </div>
      </td>
      <td className="dlp-num">{cpu}</td>
      <td className="dlp-num">{memory}</td>
      <td>
        <SparkCell values={series ?? []} />
      </td>
      <td className="dlp-occ-note" title={note}>
        {note ?? ''}
      </td>
    </tr>
  )
}

function OccupancyTable({
  sample,
  history,
  plugins,
  exited,
  sort,
  onSort,
  selectedId,
  onSelect,
  expanded,
  onToggleExpanded,
  ui,
}: {
  sample: Sample
  history: Sample[]
  plugins: PluginInfo[]
  exited: ExitedProgram[]
  sort: SortKey
  onSort: (key: SortKey) => void
  selectedId: string | null
  onSelect: (id: string) => void
  expanded: boolean
  onToggleExpanded: () => void
  ui: UiStats
}): React.ReactElement {
  const host = sample.programs.find((program) => program.id === 'host')
  const hostStats = windowStats(history, (entry) => programCpu(entry, 'host'))
  const pluginsWithStats = React.useMemo(
    () => pluginRows(history, plugins, sample.attribution.state === 'running' ? 0 : null),
    [history, plugins, sample.attribution.state],
  )
  const orderedPlugins = React.useMemo(
    () =>
      [...pluginsWithStats].sort(
        (a, b) => (b.stats.avg ?? -1) - (a.stats.avg ?? -1) || a.plugin.label.localeCompare(b.plugin.label),
      ),
    [pluginsWithStats],
  )
  const coreStats = windowStats(history, (entry) => ownerCpu(entry, 'core'))
  const runtimeStats = windowStats(history, (entry) => ownerCpu(entry, 'runtime'))
  const coreLabel = sample.attribution.owners.find((owner) => owner.id === 'core')?.label ?? 'DSH 自身'
  const runtimeLabel = sample.attribution.owners.find((owner) => owner.id === 'runtime')?.label ?? '其他'

  const programs = React.useMemo(() => {
    const copy = sample.programs.filter((program) => program.id !== 'host')
    copy.sort((a, b) => (sort === 'cpu' ? b.cpu - a.cpu || b.memory - a.memory : b.memory - a.memory || b.cpu - a.cpu))
    return copy
  }, [sample, sort])

  const cpuText = (stats: { avg: number | null }): string =>
    stats.avg === null ? '—' : percent(stats.avg, 2)

  return (
    <>
      <div className="dlp-section-title">
        <span>
          谁在占用{' '}
          <span className="dlp-section-note">
            {plugins.length} 个插件 · {programs.length} 个程序 · 按{sort === 'cpu' ? ' CPU' : '内存'}排序
          </span>
        </span>
        <span className="dlp-actions">
          <button type="button" className="dlp-btn" onClick={() => onSort('cpu')} disabled={sort === 'cpu'}>
            CPU
          </button>
          <button type="button" className="dlp-btn" onClick={() => onSort('memory')} disabled={sort === 'memory'}>
            内存
          </button>
        </span>
      </div>
      <div className="dlp-table-wrap">
        <table className="dlp-table dlp-occ">
          <thead>
            <tr>
              <th>名称</th>
              <th className="dlp-num">
                CPU<span className="dlp-th-sub">15 分钟平均</span>
              </th>
              <th className="dlp-num">
                内存<span className="dlp-th-sub">当前</span>
              </th>
              <th>
                CPU 趋势<span className="dlp-th-sub">15 分钟</span>
              </th>
              <th>说明</th>
            </tr>
          </thead>
          <tbody>
            <SectionRow title="DSH 各部分" note="界面与 GPU 在 Web 版没有可归属的进程" />
            <Row
              name="界面"
              tag="浏览器内"
              cpu="—"
              memory="—"
              note={
                ui.supported
                  ? `长帧 ${ui.longFrames} 次 · 最差 ${Math.round(ui.worstFrameMs)} ms · 只测这个标签页`
                  : '此浏览器没有长帧观察器'
              }
            />
            <Row name="GPU" tag="不可测" cpu="—" memory="—" note="Web 页面读不到浏览器 GPU 占用" />
            <Row
              name="后台"
              toggle={{ open: expanded, onToggle: onToggleExpanded }}
              cpu={host ? percent(host.cpu, 2) : '—'}
              memory={host ? bytes(host.memory) : '—'}
              series={hostStats.points}
              note={`宿主进程 + ${plugins.length} 个插件 · JS 归因${sample.attribution.state === 'running' ? '' : '已暂停'}`}
            />
            {expanded ? (
              <>
                {orderedPlugins.length === 0 ? (
                  <Row
                    name="插件清单不可用"
                    cpu="—"
                    memory="—"
                    note="宿主可能还是旧版本，重启一次 DSH 后再看"
                    indent
                  />
                ) : (
                  orderedPlugins.map((row) => (
                    <Row
                      key={row.plugin.id}
                      name={row.plugin.label}
                      sub={row.plugin.version ? `v${row.plugin.version} · 与宿主同进程` : '与宿主同进程'}
                      cpu={cpuText(row.stats)}
                      memory="—"
                      series={row.stats.points}
                      note={row.processes > 0 ? `另有 ${row.processes} 个进程` : ''}
                      indent
                    />
                  ))
                )}
                <Row
                  name={coreLabel}
                  cpu={cpuText(coreStats)}
                  memory="—"
                  series={coreStats.points}
                  note="DSH 安装目录内的 JS"
                  indent
                />
                <Row
                  name={runtimeLabel}
                  cpu={cpuText(runtimeStats)}
                  memory="—"
                  series={runtimeStats.points}
                  note="V8、Node 运行时与未归因代码"
                  indent
                />
              </>
            ) : null}

            <SectionRow title="DSH 启动的程序" note={`${programs.length} 个`} />
            {programs.length === 0 ? (
              <tr>
                <td colSpan={5} className="dlp-muted">
                  还没有读到子进程。
                </td>
              </tr>
            ) : (
              programs.map((program) => (
                <Row
                  key={program.id}
                  name={program.name}
                  kind={program.kind}
                  cpu={percent(program.cpu, 2)}
                  memory={bytes(program.memory)}
                  series={windowStats(history, (entry) => programCpu(entry, program.id)).points}
                  sub={`${program.processes} 个进程${program.plugin ? ` · ${program.plugin.label}` : ''}`}
                  note={program.command}
                  selected={program.id === selectedId}
                  onClick={() => onSelect(program.id)}
                />
              ))
            )}

            {exited.length > 0 ? (
              <>
                <SectionRow title="已退出程序" note={`${exited.length} 个 · 保留 1 小时`} />
                {exited.map((program) => (
                  <Row
                    key={`${program.id}-${program.ended}`}
                    name={program.name}
                    kind={program.kind}
                    cpu="—"
                    memory={bytes(program.memory)}
                    note={`存活 ${duration(Math.max(0, program.ended - program.started))} · ${ago(program.ended)}退出`}
                  />
                ))}
              </>
            ) : null}
          </tbody>
        </table>
      </div>
    </>
  )
}

function useSnapshot(): Snapshot {
  return React.useSyncExternalStore(store.subscribe, store.getSnapshot)
}

export function Page(): React.ReactElement {
  const snapshot = useSnapshot()
  const sample = snapshot.sample
  const [sort, setSort] = React.useState<SortKey>('cpu')
  const [selectedId, setSelectedId] = React.useState<string | null>(null)
  const [busy, setBusy] = React.useState(false)
  const [copied, setCopied] = React.useState(false)
  const [expanded, setExpanded] = React.useState(true)
  const [plugins, setPlugins] = React.useState<PluginInfo[]>([])
  const [ui, setUi] = React.useState<UiStats>(() => uiStats())

  React.useEffect(() => {
    store.setPageOpen(true)
    return () => store.setPageOpen(false)
  }, [])

  // The plugin directory changes rarely; one read per mount is enough.
  React.useEffect(() => {
    let alive = true
    post<{ plugins: PluginInfo[] }>({ action: 'plugins' })
      .then((result) => {
        if (alive) setPlugins(result.plugins)
      })
      .catch(() => {
        // the table then falls back to what the samples themselves carry
      })
    return () => {
      alive = false
    }
  }, [])

  // Long frames and slow interactions are observed in this tab only.
  React.useEffect(() => {
    startResponsiveness()
    const tick = (): void => setUi(uiStats())
    tick()
    const timer = window.setInterval(tick, 2000)
    const off = subscribeUi(tick)
    return () => {
      window.clearInterval(timer)
      off()
    }
  }, [])

  const ordered = React.useMemo(() => {
    if (!sample) return []
    const copy = [...sample.programs]
    copy.sort((a, b) => (sort === 'cpu' ? b.cpu - a.cpu || b.memory - a.memory : b.memory - a.memory || b.cpu - a.cpu))
    return copy
  }, [sample, sort])

  const selected = React.useMemo(
    () => (selectedId ? (sample?.programs.find((program) => program.id === selectedId) ?? null) : null),
    [sample, selectedId],
  )

  React.useEffect(() => {
    if (!selectedId) return
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        setSelectedId(null)
        return
      }
      if (event.key !== 'j' && event.key !== 'k') return
      const index = ordered.findIndex((program) => program.id === selectedId)
      if (index < 0) return
      const next = ordered[index + (event.key === 'j' ? 1 : -1)]
      if (next) setSelectedId(next.id)
      event.preventDefault()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [ordered, selectedId])

  const toggleProfiling = async (): Promise<void> => {
    if (!sample) return
    setBusy(true)
    try {
      await post({ action: 'profiling', enabled: sample.attribution.state !== 'running' })
      await store.refreshNow()
    } catch {
      // The next poll reports the failure in the error banner.
    } finally {
      setBusy(false)
    }
  }

  const copyReport = async (): Promise<void> => {
    if (!sample) return
    const text = buildReport(sample, uiStats(), snapshot)
    try {
      await navigator.clipboard.writeText(text)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1600)
    } catch {
      setCopied(false)
    }
  }

  const history = snapshot.history
  const cpuSeries = history.map((entry) => entry.cpu)
  const memorySeries = history.map((entry) => entry.memory)
  const treeProcesses = sample ? sample.programs.reduce((sum, program) => sum + program.processes, 0) : 0
  const heap = sample?.attribution.heapUsedMb

  return (
    <div className="dlp-page">
      <div className="dlp-inner">
        <header className="dlp-head">
          <div>
            <h1 className="dlp-title">DSH 性能监控</h1>
            <div className="dlp-sub">
              <PulseIcon /> Linux · 直读 /proc
              {sample ? ` · ${clock(sample.time)} 更新 · 采集 ${sample.collector.scanMs} ms` : ' · 等待采样'}
            </div>
          </div>
          <div className="dlp-actions">
            <button type="button" className="dlp-btn" onClick={() => void store.refreshNow()} disabled={snapshot.loading}>
              {snapshot.loading ? '采样中…' : '立即刷新'}
            </button>
            <button type="button" className="dlp-btn" onClick={() => void copyReport()} disabled={!sample}>
              {copied ? '已复制' : '复制报告'}
            </button>
            <button type="button" className="dlp-btn" onClick={() => nav.select(null)}>
              关闭
            </button>
          </div>
        </header>

        {snapshot.error ? <div className="dlp-alert">{snapshot.error}</div> : null}

        {!sample ? (
          <div className="dlp-empty">正在读取第一个样本…</div>
        ) : (
          <>
            <Verdict sample={sample} />

            <section className="dlp-stats">
              <Card
                label="DSH CPU"
                value={percent(sample.cpu, 2)}
                hint={`整机 ${percent(sample.system.cpu)} · ${round((sample.cpu / 100) * sample.cores, 2)} 核`}
              >
                <Spark values={cpuSeries} peak={Math.max(1, ...cpuSeries)} />
              </Card>
              <Card
                label="DSH 内存"
                value={bytes(sample.memory)}
                hint={`常驻集 · ${treeProcesses} 个进程`}
              >
                <Spark values={memorySeries} peak={Math.max(1, ...memorySeries) * 1.08} />
              </Card>
              <Card
                label="进程与采集"
                value={`${treeProcesses} / ${sample.collector.processCount}`}
                hint={`DSH 树 / 全机 · 扫描 ${sample.collector.scanMs} ms`}
              />
              <Card
                label="宿主 JS 堆"
                value={heap === undefined ? '—' : bytes(heap * 1024)}
                hint={sample.attribution.state === 'running' ? '归因采样运行中' : `归因${sample.attribution.state === 'paused' ? '已暂停' : '不可用'}`}
              />
              <Card
                label="界面卡顿"
                value={ui.supported ? `${ui.longFrames} 次长帧` : '不可用'}
                hint={
                  ui.supported
                    ? `最差 ${Math.round(ui.worstFrameMs)} ms · 慢交互 ${ui.slowEvents} 次`
                    : '此浏览器没有长帧观察器'
                }
              />
            </section>

            <OccupancyTable
              sample={sample}
              history={history}
              plugins={plugins}
              exited={snapshot.exited}
              sort={sort}
              onSort={setSort}
              selectedId={selectedId}
              onSelect={(id) => setSelectedId(id)}
              expanded={expanded}
              onToggleExpanded={() => setExpanded((value) => !value)}
              ui={ui}
            />

            <AttributionBlock attribution={sample.attribution} busy={busy} onToggle={() => void toggleProfiling()} />

            <details className="dlp-details">
              <summary>这些数字怎么来的</summary>
              <ul>
                <li>CPU：两次读 /proc/&lt;pid&gt;/stat 的 utime+stime 之差，除以采样间隔与逻辑核数，得到整机占比。</li>
                <li>内存：/proc/&lt;pid&gt;/status 的 VmRSS，树内逐进程求和；共享库会在多个进程里重复计入，所以是上限。</li>
                <li>整机：/proc/stat 与 /proc/meminfo；程序树按宿主进程 pid 向下展开，npm exec → sh → node 合并为一行。</li>
                <li>插件归因：宿主内 V8 CPU profiler 每 2 ms 采一次，沿调用栈找最近的插件目录，得到 JS 时间份额；插件与宿主同进程，所以拆不开内存。</li>
                <li>界面/GPU：Web 版没有 DSH 自己的渲染或 GPU 进程，界面只测这个标签页的长帧，GPU 读不到，两行都不编数字。</li>
                <li>已退出程序：样本里消失的程序留在内存里一小时，只记最后占用与存活时长。</li>
                <li>界面卡顿：这个标签页里的长动画帧（&gt;50 ms 的帧）与慢交互（&gt;200 ms 的事件），一小时窗口，只描述渲染这页的浏览器。</li>
                <li>PSS：详情抽屉里读 /proc/&lt;pid&gt;/smaps_rollup，共享页按比例分摊，比 VmRSS 更接近真实占用。</li>
                <li>命令行在采集时脱敏：密钥类旗标（-s、--token 等）与形似凭据的串都显示为 ***。</li>
              </ul>
            </details>

            <div className="dlp-sub">
              历史窗口 1 小时 · 上次数据 {snapshot.updatedAt ? ago(snapshot.updatedAt) : '—'}
            </div>
          </>
        )}
      </div>

      {selected ? <Drawer program={selected} onClose={() => setSelectedId(null)} /> : null}
    </div>
  )
}
