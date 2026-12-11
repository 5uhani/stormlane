import type { Map as MLMap } from 'maplibre-gl'
import type { WeatherField } from './field'

const TILE = 512

/**
 * Wind particles drawn on a 2D canvas laid over the map. Particles live in
 * normalised mercator space and are advected by the field's wind at the
 * scrubber hour; trails come from fading the previous frame each tick.
 * The map has rotation and pitch disabled, so projection is a cheap affine map.
 */
export class WindParticles {
  private ctx: CanvasRenderingContext2D
  private xs: Float32Array
  private ys: Float32Array
  private age: Float32Array
  private count: number
  private raf = 0
  private tmp = new Float32Array(3)
  private pt = new Float32Array(2)
  private running = false
  private clearNext = true
  private reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches
  field: WeatherField | null = null

  private map: MLMap
  private canvas: HTMLCanvasElement

  constructor(map: MLMap, canvas: HTMLCanvasElement, count = 2200) {
    this.map = map
    this.canvas = canvas
    this.ctx = canvas.getContext('2d')!
    this.count = count
    this.xs = new Float32Array(count)
    this.ys = new Float32Array(count)
    this.age = new Float32Array(count)
    map.on('movestart', this.onMove)
    map.on('move', this.onMove)
    map.on('resize', this.resize)
    this.resize()
  }

  private onMove = () => {
    this.clearNext = true
  }

  resize = () => {
    const r = this.map.getContainer().getBoundingClientRect()
    const dpr = Math.min(2, window.devicePixelRatio || 1)
    this.canvas.width = r.width * dpr
    this.canvas.height = r.height * dpr
    this.canvas.style.width = `${r.width}px`
    this.canvas.style.height = `${r.height}px`
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    this.clearNext = true
  }

  setField(field: WeatherField | null) {
    this.field = field
    if (!field) return
    for (let i = 0; i < this.count; i++) this.respawn(i, true)
    this.clearNext = true
  }

  private respawn(i: number, randomAge = false) {
    if (!this.field) return
    this.field.randomPoint(this.pt)
    this.xs[i] = this.pt[0]
    this.ys[i] = this.pt[1]
    this.age[i] = randomAge ? Math.random() * 80 : 0
  }

  start() {
    if (this.running || this.reduced) return
    this.running = true
    const loop = () => {
      if (!this.running) return
      this.frame()
      this.raf = requestAnimationFrame(loop)
    }
    this.raf = requestAnimationFrame(loop)
  }

  stop() {
    this.running = false
    cancelAnimationFrame(this.raf)
    const r = this.map.getContainer().getBoundingClientRect()
    this.ctx.clearRect(0, 0, r.width, r.height)
  }

  private frame() {
    const f = this.field
    const r = this.map.getContainer().getBoundingClientRect()
    const W = r.width
    const H = r.height
    const ctx = this.ctx
    if (this.clearNext) {
      ctx.clearRect(0, 0, W, H)
      this.clearNext = false
    } else {
      ctx.globalCompositeOperation = 'destination-in'
      ctx.fillStyle = 'rgba(0,0,0,0.9)'
      ctx.fillRect(0, 0, W, H)
      ctx.globalCompositeOperation = 'source-over'
    }
    if (!f) return

    const zoom = this.map.getZoom()
    const ws = TILE * Math.pow(2, zoom)
    const c = this.map.getCenter()
    const cx = (c.lng + 180) / 360
    const s = Math.sin((c.lat * Math.PI) / 180)
    const cy = 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)
    // Screen speed: ~0.09 px per mph per frame, independent of zoom.
    const k = 0.09 / ws

    ctx.lineWidth = 1.1
    ctx.lineCap = 'round'
    const buckets: number[][] = [[], [], [], []]
    for (let i = 0; i < this.count; i++) {
      const x = this.xs[i]
      const y = this.ys[i]
      if (this.age[i] > 90 || !f.sampleWind(x, y, this.tmp)) {
        this.respawn(i)
        continue
      }
      const u = this.tmp[0]
      const v = this.tmp[1]
      const nx = x + u * k
      const ny = y - v * k
      this.xs[i] = nx
      this.ys[i] = ny
      this.age[i] += 1
      const sx0 = (x - cx) * ws + W / 2
      const sy0 = (y - cy) * ws + H / 2
      const sx1 = (nx - cx) * ws + W / 2
      const sy1 = (ny - cy) * ws + H / 2
      if (sx1 < -20 || sy1 < -20 || sx1 > W + 20 || sy1 > H + 20) continue
      const speed = Math.hypot(u, v)
      const b = speed < 15 ? 0 : speed < 25 ? 1 : speed < 40 ? 2 : 3
      buckets[b].push(sx0, sy0, sx1, sy1)
    }
    const styles = ['rgba(214,236,242,0.35)', 'rgba(226,242,246,0.55)', 'rgba(255,238,200,0.75)', 'rgba(255,214,214,0.9)']
    buckets.forEach((seg, b) => {
      if (!seg.length) return
      ctx.strokeStyle = styles[b]
      ctx.beginPath()
      for (let q = 0; q < seg.length; q += 4) {
        ctx.moveTo(seg[q], seg[q + 1])
        ctx.lineTo(seg[q + 2], seg[q + 3])
      }
      ctx.stroke()
    })
  }

  destroy() {
    this.stop()
    this.map.off('movestart', this.onMove)
    this.map.off('move', this.onMove)
    this.map.off('resize', this.resize)
  }
}
