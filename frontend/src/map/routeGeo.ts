import { levelColor } from '../lib/risk'
import type { Route } from '../lib/types'
import { mercX, mercY } from './field'

export type RouteGeo = {
  route: Route
  merc: number[] // cumulative mercator length fraction per vertex (0..1), matches line-progress
  stops: [number, string][] // risk colour stops along line-progress
}

function bisect(arr: number[], x: number) {
  let lo = 0
  let hi = arr.length - 1
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1
    if (arr[mid] <= x) lo = mid
    else hi = mid
  }
  return lo
}

export function buildRouteGeo(route: Route): RouteGeo {
  const c = route.geometry.coordinates
  const cum = [0]
  for (let i = 1; i < c.length; i++) {
    const dx = mercX(c[i][0]) - mercX(c[i - 1][0])
    const dy = mercY(c[i][1]) - mercY(c[i - 1][1])
    cum.push(cum[i - 1] + Math.hypot(dx, dy))
  }
  const total = cum[cum.length - 1] || 1
  const merc = cum.map((v) => v / total)
  const miles = route.geometry.miles

  const progressAtMile = (m: number) => {
    const i = bisect(miles, m)
    const span = miles[i + 1] - miles[i]
    const f = span > 0 ? (m - miles[i]) / span : 0
    return merc[i] + (merc[Math.min(i + 1, merc.length - 1)] - merc[i]) * Math.max(0, Math.min(1, f))
  }

  // Each checkpoint colours the stretch it owns; boundaries blend over ~1.5 mi.
  const stops: [number, string][] = []
  const cps = route.checkpoints
  const totalMi = route.summary.distance_mi || 1
  const blend = Math.min(1.5, totalMi * 0.002)
  cps.forEach((cp, i) => {
    const color = levelColor(cp.risk?.level)
    const start = i === 0 ? 0 : (cps[i - 1].mile + cp.mile) / 2 + blend
    const end = i === cps.length - 1 ? totalMi : (cp.mile + cps[i + 1].mile) / 2 - blend
    stops.push([progressAtMile(Math.max(0, start)), color])
    if (end > start) stops.push([progressAtMile(Math.min(totalMi, end)), color])
  })
  // line-gradient needs strictly ascending stops
  const clean: [number, string][] = []
  for (const s of stops) {
    if (!clean.length || s[0] > clean[clean.length - 1][0] + 1e-7) clean.push(s)
  }
  return { route, merc, stops: clean }
}

/** line-gradient expression, optionally revealed only up to `reveal` (0..1). */
export function gradientExpr(stops: [number, string][], reveal = 1): unknown[] {
  const expr: unknown[] = ['interpolate', ['linear'], ['line-progress']]
  if (reveal >= 1) {
    if (stops.length === 1) return [...expr, 0, stops[0][1], 1, stops[0][1]]
    for (const [p, c] of stops) expr.push(p, c)
    return expr
  }
  const r = Math.max(0.0005, reveal)
  let last = stops[0][1]
  let lastP = -1
  for (const [p, c] of stops) {
    if (p >= r) break
    expr.push(p, c)
    last = c
    lastP = p
  }
  if (r > lastP + 1e-6) expr.push(r, last)
  expr.push(Math.min(1, r + 0.0004), 'rgba(0,0,0,0)')
  if (r + 0.0004 < 1) expr.push(1, 'rgba(0,0,0,0)')
  if (expr.length < 7) return [...['interpolate', ['linear'], ['line-progress']], 0, 'rgba(0,0,0,0)', 1, 'rgba(0,0,0,0)']
  return expr
}

/** Position, bearing and mile of the truck `seconds` after departure. */
export function positionAt(route: Route, seconds: number) {
  const { coordinates: c, seconds: t, miles } = route.geometry
  const arrived = seconds >= t[t.length - 1]
  const s = Math.max(0, Math.min(t[t.length - 1], seconds))
  const i = Math.min(c.length - 2, bisect(t, s))
  const span = t[i + 1] - t[i]
  const f = span > 0 ? (s - t[i]) / span : 0
  const lon = c[i][0] + (c[i + 1][0] - c[i][0]) * f
  const lat = c[i][1] + (c[i + 1][1] - c[i][1]) * f
  // Bearing over a short look-ahead so it doesn't jitter on tiny segments.
  const j = Math.min(c.length - 1, i + 4)
  const k = Math.max(0, j - 6)
  const dx = (c[j][0] - c[k][0]) * Math.cos((lat * Math.PI) / 180)
  const dy = c[j][1] - c[k][1]
  const bearing = (Math.atan2(dx, dy) * 180) / Math.PI
  const mile = miles[i] + (miles[i + 1] - miles[i]) * f
  return { lon, lat, bearing, mile, arrived }
}

/** The checkpoint whose owned stretch contains `mile`. */
export function checkpointAtMile(route: Route, mile: number) {
  const cps = route.checkpoints
  let best = cps[0]
  for (const cp of cps) {
    if (Math.abs(cp.mile - mile) < Math.abs(best.mile - mile)) best = cp
  }
  return best
}
