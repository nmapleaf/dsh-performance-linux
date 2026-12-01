/**
 * Number and time formatting for the panel. Kept separate so the components read
 * as layout, not as arithmetic.
 */

export function percent(value: number, digits = 1): string {
  return `${value.toFixed(digits)}%`
}

/** Resident memory is collected in kB. */
export function bytes(kb: number): string {
  const mb = kb / 1024
  if (mb >= 1024) return `${(mb / 1024).toFixed(2)} GB`
  return `${Math.round(mb)} MB`
}

export function clock(time: number): string {
  return new Date(time).toLocaleTimeString('zh-CN', { hour12: false })
}

export function duration(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)} 毫秒`
  const seconds = ms / 1000
  if (seconds < 60) return `${seconds.toFixed(1)} 秒`
  const minutes = Math.floor(seconds / 60)
  return `${minutes} 分 ${Math.round(seconds % 60)} 秒`
}

export function ago(time: number, now = Date.now()): string {
  const diff = Math.max(0, now - time)
  if (diff < 60_000) return `${Math.max(1, Math.round(diff / 1000))} 秒前`
  if (diff < 3_600_000) return `${Math.round(diff / 60_000)} 分钟前`
  return `${Math.round(diff / 3_600_000)} 小时前`
}

/** One decimal, but no trailing `.0`. */
export function round(value: number, digits = 1): string {
  return value.toFixed(digits).replace(/\.0+$/, '')
}
