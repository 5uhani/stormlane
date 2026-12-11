import { rampRGBA, toIndex } from '../lib/risk'
import type { Heatmap, Metric } from '../lib/types'

/** Normalised Web Mercator (0..1, y grows southward), the space MapLibre renders in. */
export const mercX = (lon: number) => (lon + 180) / 360
export const mercY = (lat: number) => {
  const s = Math.sin((Math.max(-85, Math.min(85, lat)) * Math.PI) / 180)
  return 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)
}
export const unmercY = (y: number) => (360 / Math.PI) * Math.atan(Math.exp((0.5 - y) * 2 * Math.PI)) - 90

const SCALE = 12 // canvas pixels per grid cell

/**
 * The 0–48 h weather field on a regular grid, plus everything needed to draw it
 * at any fractional hour: heat-colour canvas frames and wind vectors for particles.
 */
export class WeatherField {
  readonly nx: number
  readonly ny: number
  readonly steps: number // hours + 1
  readonly x0: number
  readonly x1: number
  readonly y0: number // north edge (smaller y)
  readonly y1: number
  readonly t0: number
  readonly corridor: number
  readonly cellMi: number
  private dist: Float32Array
  private data: Record<Metric, Float32Array>
  private u: Float32Array
  private v: Float32Array
  readonly active: number[]

  // Per-frame scratch, recomputed by prepare()
  private cur = new Float32Array(0)
  private curU = new Float32Array(0)
  private curV = new Float32Array(0)
  private curMask = new Float32Array(0)
  private preparedKey = ''
  readonly canvas: HTMLCanvasElement
  private ctx: CanvasRenderingContext2D
  private image: ImageData
  private pxMask: Float32Array
  private px: Float32Array // upsampled values for the current frame (NaN = empty)

  constructor(hm: Heatmap) {
    this.nx = hm.nx
    this.ny = hm.ny
    this.steps = hm.hours + 1
    this.t0 = hm.t0
    this.x0 = mercX(hm.bounds.west)
    this.x1 = mercX(hm.bounds.east)
    this.y0 = mercY(hm.bounds.north)
    this.y1 = mercY(hm.bounds.south)
    this.corridor = hm.corridor_mi
    const spanMi = (hm.bounds.east - hm.bounds.west) * 69 * Math.cos((((hm.bounds.north + hm.bounds.south) / 2) * Math.PI) / 180)
    this.cellMi = spanMi / (hm.nx - 1)
    this.dist = Float32Array.from(hm.distance_mi)
    this.active = hm.cells

    const n = hm.nx * hm.ny * this.steps
    const mk = () => new Float32Array(n).fill(NaN)
    this.data = { risk: mk(), wind: mk(), rain: mk(), snow: mk() }
    this.u = new Float32Array(n)
    this.v = new Float32Array(n)
    hm.cells.forEach((cell, c) => {
      for (let h = 0; h < this.steps; h++) {
        const o = cell * this.steps + h
        const mph = hm.layers.wind_mph[c][h]
        const dir = (hm.layers.wind_dir[c][h] * Math.PI) / 180
        this.data.risk[o] = hm.layers.risk[c][h] / 100
        this.data.wind[o] = toIndex(mph, 'wind')
        this.data.rain[o] = toIndex(hm.layers.rain_in[c][h], 'rain')
        this.data.snow[o] = toIndex(hm.layers.snow_in[c][h], 'snow')
        // Meteorological direction is where wind comes FROM; vectors point downwind.
        this.u[o] = -mph * Math.sin(dir)
        this.v[o] = -mph * Math.cos(dir)
      }
    })

    this.canvas = document.createElement('canvas')
    this.canvas.width = (hm.nx - 1) * SCALE + 1
    this.canvas.height = (hm.ny - 1) * SCALE + 1
    this.ctx = this.canvas.getContext('2d')!
    this.image = this.ctx.createImageData(this.canvas.width, this.canvas.height)
    this.px = new Float32Array(this.canvas.width * this.canvas.height)
    this.pxMask = new Float32Array(this.px.length)
  }

  /** Corner coordinates for a MapLibre canvas source (half-pixel outset so pixel centres sit on grid points). */
  coordinates(): [[number, number], [number, number], [number, number], [number, number]] {
    const hx = (this.x1 - this.x0) / (this.nx - 1) / (2 * SCALE)
    const hy = (this.y1 - this.y0) / (this.ny - 1) / (2 * SCALE)
    const w = (this.x0 - hx) * 360 - 180
    const e = (this.x1 + hx) * 360 - 180
    const n = unmercY(this.y0 - hy)
    const s = unmercY(this.y1 + hy)
    return [[w, n], [e, n], [e, s], [w, s]]
  }

  /** Blend the two bracketing hours into per-cell scratch arrays. */
  prepare(hour: number, metric: Metric) {
    const key = `${hour.toFixed(3)}|${metric}`
    if (key === this.preparedKey) return
    this.preparedKey = key
    const cells = this.nx * this.ny
    if (this.cur.length !== cells) {
      this.cur = new Float32Array(cells)
      this.curU = new Float32Array(cells)
      this.curV = new Float32Array(cells)
      this.curMask = new Float32Array(cells)
      const inner = this.corridor - this.cellMi * 0.6
      const outer = this.corridor + this.cellMi * 0.9
      for (let k = 0; k < cells; k++) {
        const t = Math.max(0, Math.min(1, (outer - this.dist[k]) / (outer - inner)))
        this.curMask[k] = t * t * (3 - 2 * t)
      }
    }
    const h = Math.max(0, Math.min(this.steps - 1, hour))
    const h0 = Math.floor(h)
    const h1 = Math.min(this.steps - 1, h0 + 1)
    const f = h - h0
    const src = this.data[metric]
    for (let k = 0; k < cells; k++) {
      const a = k * this.steps
      const v0 = src[a + h0]
      this.cur[k] = v0 + (src[a + h1] - v0) * f
      const u0 = this.u[a + h0]
      const w0 = this.v[a + h0]
      this.curU[k] = u0 + (this.u[a + h1] - u0) * f
      this.curV[k] = w0 + (this.v[a + h1] - w0) * f
    }
  }

  /**
   * Paint the prepared field: bilinear upsampling of values (not colours, so the
   * colour bands follow real contours), then 1-px isolines wherever the risk
   * band changes between neighbouring pixels.
   */
  paint() {
    const { nx, ny } = this
    const W = this.canvas.width
    const H = this.canvas.height
    const vals = this.px
    const masks = this.image.data // reuse alpha channel scratch below
    const c = this.cur
    const m = this.curMask
    const maskArr = this.pxMask
    for (let y = 0; y < H; y++) {
      const gy = y / SCALE
      const j0 = Math.min(ny - 2, Math.floor(gy))
      const fy = gy - j0
      for (let x = 0; x < W; x++) {
        const gx = x / SCALE
        const i0 = Math.min(nx - 2, Math.floor(gx))
        const fx = gx - i0
        const k00 = j0 * nx + i0
        const k10 = k00 + 1
        const k01 = k00 + nx
        const k11 = k01 + 1
        const w00 = (1 - fx) * (1 - fy)
        const w10 = fx * (1 - fy)
        const w01 = (1 - fx) * fy
        const w11 = fx * fy
        const p = y * W + x
        const mask = m[k00] * w00 + m[k10] * w10 + m[k01] * w01 + m[k11] * w11
        let sum = 0
        let wsum = 0
        if (c[k00] === c[k00]) { sum += c[k00] * w00; wsum += w00 }
        if (c[k10] === c[k10]) { sum += c[k10] * w10; wsum += w10 }
        if (c[k01] === c[k01]) { sum += c[k01] * w01; wsum += w01 }
        if (c[k11] === c[k11]) { sum += c[k11] * w11; wsum += w11 }
        maskArr[p] = mask
        vals[p] = wsum < 1e-3 || mask < 0.01 ? NaN : sum / wsum
      }
    }
    const rgba = new Uint8ClampedArray(4)
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const p = y * W + x
        const o = p * 4
        const v = vals[p]
        if (v !== v) {
          masks[o + 3] = 0
          continue
        }
        const mask = maskArr[p]
        rampRGBA(v, rgba, 0)
        let alpha = rgba[3] * mask
        const band = Math.floor(v)
        const left = x > 0 ? vals[p - 1] : v
        const up = y > 0 ? vals[p - W] : v
        const edge = (left === left && Math.floor(left) !== band && Math.max(band, Math.floor(left)) >= 1) ||
          (up === up && Math.floor(up) !== band && Math.max(band, Math.floor(up)) >= 1)
        if (edge) {
          alpha = Math.min(255, alpha + 110 * mask)
          rgba[0] = Math.min(255, rgba[0] + 50)
          rgba[1] = Math.min(255, rgba[1] + 50)
          rgba[2] = Math.min(255, rgba[2] + 50)
        }
        masks[o] = rgba[0]
        masks[o + 1] = rgba[1]
        masks[o + 2] = rgba[2]
        masks[o + 3] = alpha
      }
    }
    this.ctx.putImageData(this.image, 0, 0)
  }

  /** Grid coordinates for a normalised-mercator point, or null outside the grid. */
  private grid(x: number, y: number): [number, number] | null {
    const gx = ((x - this.x0) / (this.x1 - this.x0)) * (this.nx - 1)
    const gy = ((y - this.y0) / (this.y1 - this.y0)) * (this.ny - 1)
    if (gx < 0 || gy < 0 || gx >= this.nx - 1 || gy >= this.ny - 1) return null
    return [gx, gy]
  }

  /** Wind vector (mph, east/north) and corridor mask at a point, from the prepared hour. Writes into out. */
  sampleWind(x: number, y: number, out: Float32Array): boolean {
    const g = this.grid(x, y)
    if (!g) return false
    const i0 = Math.floor(g[0])
    const j0 = Math.floor(g[1])
    const fx = g[0] - i0
    const fy = g[1] - j0
    const k = j0 * this.nx + i0
    const ks = [k, k + 1, k + this.nx, k + this.nx + 1]
    const ws = [(1 - fx) * (1 - fy), fx * (1 - fy), (1 - fx) * fy, fx * fy]
    let u = 0
    let v = 0
    let m = 0
    for (let q = 0; q < 4; q++) {
      u += this.curU[ks[q]] * ws[q]
      v += this.curV[ks[q]] * ws[q]
      m += this.curMask[ks[q]] * ws[q]
    }
    out[0] = u
    out[1] = v
    out[2] = m
    return m > 0.05
  }

  /** A random point inside the corridor, in normalised mercator. */
  randomPoint(out: Float32Array) {
    const k = this.active[(Math.random() * this.active.length) | 0]
    const i = (k % this.nx) + (Math.random() - 0.5)
    const j = Math.floor(k / this.nx) + (Math.random() - 0.5)
    out[0] = this.x0 + (i / (this.nx - 1)) * (this.x1 - this.x0)
    out[1] = this.y0 + (j / (this.ny - 1)) * (this.y1 - this.y0)
  }

  /** Raw-ish readout under the cursor for the legend probe. */
  valueAt(lon: number, lat: number): number | null {
    const g = this.grid(mercX(lon), mercY(lat))
    if (!g) return null
    const k = Math.round(g[1]) * this.nx + Math.round(g[0])
    const v = this.cur[k]
    return v === v && this.curMask[k] > 0.2 ? v : null
  }
}
