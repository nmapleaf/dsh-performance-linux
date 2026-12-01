/**
 * The sidebar footer entry: a live CPU and memory reading that opens the panel.
 */
import * as React from 'react'
import { PANEL, type Sample } from '../contracts.js'
import { bytes, percent, round } from './format.js'
import { PulseIcon } from './icons.js'
import { nav } from './nav.js'
import { store } from './store.js'

function stateOf(sample: Sample | null, error: string | null): string {
  if (error) return 'error'
  if (!sample) return 'idle'
  return sample.attribution.state === 'unavailable' ? 'unavailable' : sample.attribution.state
}

export function Entry(): React.ReactElement {
  const snapshot = React.useSyncExternalStore(store.subscribe, store.getSnapshot)
  const { sample, error } = snapshot
  const state = stateOf(sample, error)

  const text = sample
    ? `${round(sample.cpu, 2)}% · ${bytes(sample.memory)}`
    : error
      ? '不可用'
      : '读取中…'

  return (
    <button
      type="button"
      className="dlp-entry dlp-panel-button"
      title={error ?? (sample ? `整机 CPU ${percent(sample.system.cpu)}，点击查看详情` : '点击查看 DSH 性能')}
      onClick={() => nav.select(PANEL)}
    >
      <span className="dlp-entry-icon">
        <PulseIcon size={14} />
        <span className="dlp-dot" data-state={state} aria-hidden="true" />
      </span>
      <span className="dlp-entry-name">DSH 性能监控</span>
      <span className="dlp-entry-value">{text}</span>
    </button>
  )
}
