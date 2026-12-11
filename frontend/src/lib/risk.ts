import type { LevelKey } from './types'

export const LEVELS: { key: LevelKey; label: string; color: string; rgb: [number, number, number] }[] = [
  { key: 'low', label: 'Low', color: '#43C6AC', rgb: [67, 198, 172] },
  { key: 'moderate', label: 'Moderate', color: '#F2D04B', rgb: [242, 208, 75] },
  { key: 'high', label: 'High', color: '#F5913E', rgb: [245, 145, 62] },
  { key: 'severe', label: 'Severe', color: '#EE4B55', rgb: [238, 75, 85] },
  { key: 'no_travel', label: 'No Travel', color: '#C266F0', rgb: [194, 102, 240] },
]
export const UNKNOWN_COLOR = '#55707F'

export const levelColor = (level: number | null | undefined) =>
  level == null ? UNKNOWN_COLOR : LEVELS[Math.max(0, Math.min(4, level))].color
export const levelLabel = (level: number | null | undefined) =>
  level == null ? 'No forecast' : LEVELS[Math.max(0, Math.min(4, level))].label

// Band edges from the brief, as index knots 0..4 (same mapping as the backend).
const KNOTS = {
  wind: [0, 25, 35, 45, 55],
  rain: [0, 0.1, 0.25, 0.5, 1.0],
  snow: [0, 0.5, 1, 2, 3],
} as const

export function toIndex(value: number, metric: keyof typeof KNOTS): number {
  const k = KNOTS[metric]
  if (value <= 0) return 0
  for (let i = 1; i < k.length; i++) {
    if (value < k[i]) return i - 1 + (value - k[i - 1]) / (k[i] - k[i - 1])
  }
  return 4
}

/**
 * Colour ramp for the heat field: calm air stays nearly clear so the map
 * reads through it; each band edge lands on the matching risk colour.
 */
export function rampRGBA(index: number, out: Uint8ClampedArray, o: number) {
  const x = Math.max(0, Math.min(4, index))
  const lo = Math.min(3, Math.floor(x))
  const f = x - lo
  const a = LEVELS[lo].rgb
  const b = LEVELS[lo + 1].rgb
  out[o] = a[0] + (b[0] - a[0]) * f
  out[o + 1] = a[1] + (b[1] - a[1]) * f
  out[o + 2] = a[2] + (b[2] - a[2]) * f
  // alpha: 0 → 0, 0.6 → .14, 1 → .30, 2 → .46, 3 → .58, 4 → .70
  const alpha = x < 0.6 ? (x / 0.6) * 0.14 : x < 1 ? 0.14 + (x - 0.6) * 0.4 : 0.3 + (x - 1) * 0.135
  out[o + 3] = alpha * 255
}

export const fmtMiles = (mi: number) => (mi >= 100 ? Math.round(mi).toLocaleString() : mi.toFixed(1).replace(/\.0$/, ''))

export function fmtDuration(seconds: number) {
  const m = Math.round(seconds / 60)
  const h = Math.floor(m / 60)
  return h ? `${h}h ${String(m % 60).padStart(2, '0')}m` : `${m}m`
}

const dayFmt = new Intl.DateTimeFormat(undefined, { weekday: 'short' })
const timeFmt = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' })
const hourFmt = new Intl.DateTimeFormat(undefined, { hour: 'numeric' })

export const fmtClock = (d: Date | string | number) => timeFmt.format(new Date(d))
export const fmtDayClock = (d: Date | string | number) => `${dayFmt.format(new Date(d))} ${timeFmt.format(new Date(d))}`
export const fmtDayHour = (d: Date | string | number) => `${dayFmt.format(new Date(d))} ${hourFmt.format(new Date(d))}`

export function compass(deg: number) {
  return ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'][Math.round(deg / 45) % 8]
}
