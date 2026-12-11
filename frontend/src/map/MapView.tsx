import maplibregl, { type CanvasSource, type Map as MLMap, type StyleSpecification } from 'maplibre-gl'
import 'maplibre-gl/dist/maplibre-gl.css'
import { useEffect, useMemo, useRef, useState } from 'react'
import { clock } from '../lib/clock'
import { compass, fmtClock, levelColor, levelLabel } from '../lib/risk'
import type { Checkpoint, Metric, Plan } from '../lib/types'
import type { WeatherField } from './field'
import { WindParticles } from './particles'
import { buildRouteGeo, gradientExpr, positionAt, type RouteGeo } from './routeGeo'

const STYLE_URL = 'https://basemaps.cartocdn.com/gl/dark-matter-gl-style/style.json'
const BG = '#0B1822'
const FALLBACK_STYLE: StyleSpecification = {
  version: 8,
  sources: {},
  layers: [{ id: 'bg', type: 'background', paint: { 'background-color': BG } }],
}

async function loadStyle(): Promise<StyleSpecification> {
  try {
    const ctrl = new AbortController()
    const t = setTimeout(() => ctrl.abort(), 4000)
    const res = await fetch(STYLE_URL, { signal: ctrl.signal })
    clearTimeout(t)
    if (!res.ok) throw new Error()
    const style = (await res.json()) as StyleSpecification
    // Tint the basemap toward the storm-slate palette.
    for (const layer of style.layers) {
      if (layer.type === 'background') layer.paint = { 'background-color': BG }
      if (layer.type === 'fill' && /water/.test(layer.id)) layer.paint = { ...layer.paint, 'fill-color': '#08131B' }
    }
    return style
  } catch {
    return FALLBACK_STYLE
  }
}

export type HoverRef = { routeId: string; index: number } | null
export type Padding = { top: number; right: number; bottom: number; left: number }

type Props = {
  plan: Plan | null
  field: WeatherField | null
  selectedId: string | null
  onSelect: (id: string) => void
  hover: HoverRef
  onHover: (h: HoverRef) => void
  metric: Metric
  showHeat: boolean
  showWind: boolean
  padding: Padding
}

const TRUCK_SVG = `<svg viewBox="0 0 32 32" width="30" height="30" aria-hidden="true">
  <path d="M10 26 V9 a6 6 0 0 1 12 0 V26 z" fill="currentColor" opacity=".28"/>
  <rect x="11.5" y="12" width="9" height="15" rx="1.6" fill="#E9F1F3"/>
  <rect x="11" y="4.5" width="10" height="7" rx="2.2" fill="currentColor"/>
  <rect x="12.6" y="5.6" width="6.8" height="2.4" rx="1" fill="#0B1822" opacity=".75"/>
</svg>`

export default function MapView(props: Props) {
  const { plan, field, selectedId, onSelect, hover, onHover, metric, showHeat, showWind, padding } = props
  const container = useRef<HTMLDivElement>(null)
  const windCanvas = useRef<HTMLCanvasElement>(null)
  const mapRef = useRef<MLMap | null>(null)
  const particles = useRef<WindParticles | null>(null)
  const markers = useRef<maplibregl.Marker[]>([])
  const trucks = useRef<Map<string, { marker: maplibregl.Marker; el: HTMLDivElement }>>(new Map())
  const [ready, setReady] = useState(false)
  const [, setTick] = useState(0)
  const live = useRef({ metric, selectedId, showHeat, field })
  live.current = { metric, selectedId, showHeat, field }

  const geos = useMemo<RouteGeo[]>(() => (plan ? plan.routes.map(buildRouteGeo) : []), [plan])

  // --- map bootstrap -----------------------------------------------------------
  useEffect(() => {
    let disposed = false
    loadStyle().then((style) => {
      if (disposed || !container.current) return
      const map = new maplibregl.Map({
        container: container.current,
        style,
        center: [-97.5, 38.5],
        zoom: 3.6,
        minZoom: 2.5,
        maxZoom: 13,
        dragRotate: false,
        pitchWithRotate: false,
        attributionControl: { compact: true },
        fadeDuration: 0,
      })
      map.touchZoomRotate.disableRotation()
      map.keyboard.disableRotation()
      map.on('load', () => {
        mapRef.current = map
        if (windCanvas.current) particles.current = new WindParticles(map, windCanvas.current)
        map.on('move', () => setTick((t) => t + 1))
        setReady(true)
      })
    })
    return () => {
      disposed = true
      particles.current?.destroy()
      mapRef.current?.remove()
      mapRef.current = null
    }
  }, [])

  // --- routes: sources, layers, reveal animation ------------------------------
  useEffect(() => {
    const map = mapRef.current
    if (!map || !ready) return
    const ids = ['A', 'B', 'C']
    for (const id of ids) {
      for (const l of [`route-glow-${id}`, `route-casing-${id}`, `route-line-${id}`, `route-hit-${id}`]) {
        if (map.getLayer(l)) map.removeLayer(l)
      }
      if (map.getSource(`route-${id}`)) map.removeSource(`route-${id}`)
    }
    for (const l of ['cp-halo', 'cp-dot', 'cp-focus']) if (map.getLayer(l)) map.removeLayer(l)
    if (map.getSource('cps')) map.removeSource('cps')
    markers.current.forEach((m) => m.remove())
    markers.current = []
    trucks.current.forEach((t) => t.marker.remove())
    trucks.current.clear()
    if (!plan) return

    // Layer handlers registered for this plan, removed again on cleanup.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const handlers: [string, string, (e: any) => void][] = []
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const on = (type: string, layer: string, fn: (e: any) => void) => {
      map.on(type as 'click', layer, fn)
      handlers.push([type, layer, fn])
    }

    // Draw the recommended route last so it sits on top.
    const ordered = [...geos].sort((a, b) => Number(a.route.recommended) - Number(b.route.recommended))
    for (const g of ordered) {
      const id = g.route.id
      map.addSource(`route-${id}`, {
        type: 'geojson',
        lineMetrics: true,
        data: { type: 'Feature', properties: { id }, geometry: { type: 'LineString', coordinates: g.route.geometry.coordinates } },
      })
      map.addLayer({
        id: `route-casing-${id}`, type: 'line', source: `route-${id}`,
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': '#050D13', 'line-width': 9, 'line-opacity': 0 },
      })
      map.addLayer({
        id: `route-glow-${id}`, type: 'line', source: `route-${id}`,
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-width': 16, 'line-blur': 12, 'line-opacity': 0.0, 'line-gradient': gradientExpr(g.stops, 0) as never },
      })
      map.addLayer({
        id: `route-line-${id}`, type: 'line', source: `route-${id}`,
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-width': 4, 'line-gradient': gradientExpr(g.stops, 0) as never },
      })
      map.addLayer({
        id: `route-hit-${id}`, type: 'line', source: `route-${id}`,
        paint: { 'line-width': 22, 'line-opacity': 0 },
      })
      on('click', `route-hit-${id}`, () => onSelectRef.current(id))
      on('mouseenter', `route-hit-${id}`, () => (map.getCanvas().style.cursor = 'pointer'))
      on('mouseleave', `route-hit-${id}`, () => (map.getCanvas().style.cursor = ''))
    }

    map.addSource('cps', {
      type: 'geojson',
      data: {
        type: 'FeatureCollection',
        features: plan.routes.flatMap((r) =>
          r.checkpoints.map((cp) => ({
            type: 'Feature' as const,
            id: `${r.id}-${cp.index}`,
            properties: { route: r.id, index: cp.index, color: levelColor(cp.risk?.level), level: cp.risk?.level ?? -1 },
            geometry: { type: 'Point' as const, coordinates: [cp.lon, cp.lat] },
          })),
        ),
      },
    })
    map.addLayer({
      id: 'cp-halo', type: 'circle', source: 'cps',
      paint: {
        'circle-color': ['get', 'color'],
        'circle-radius': ['interpolate', ['linear'], ['get', 'level'], -1, 0, 1, 0, 2, 9, 3, 13, 4, 16],
        'circle-blur': 0.9,
        'circle-opacity': 0,
      },
    })
    map.addLayer({
      id: 'cp-dot', type: 'circle', source: 'cps',
      paint: {
        'circle-color': ['get', 'color'],
        'circle-radius': 3.5,
        'circle-stroke-color': '#06121A',
        'circle-stroke-width': 1.5,
        'circle-opacity': 0,
        'circle-stroke-opacity': 0,
      },
    })
    map.addLayer({
      id: 'cp-focus', type: 'circle', source: 'cps', filter: ['==', ['get', 'index'], -99],
      paint: {
        'circle-color': 'rgba(0,0,0,0)', 'circle-radius': 11,
        'circle-stroke-color': '#F4FAFB', 'circle-stroke-width': 2.2,
      },
    })
    on('mousemove', 'cp-dot', (e: maplibregl.MapLayerMouseEvent) => {
      const f = e.features?.find((x) => x.properties.route === live.current.selectedId) ?? e.features?.[0]
      if (f) onHoverRef.current({ routeId: f.properties.route as string, index: f.properties.index as number })
      map.getCanvas().style.cursor = 'pointer'
    })
    on('mouseleave', 'cp-dot', () => {
      onHoverRef.current(null)
      map.getCanvas().style.cursor = ''
    })

    // Endpoint pins
    const pin = (cls: string, text: string, lngLat: [number, number]) => {
      const el = document.createElement('div')
      el.className = `pin ${cls}`
      el.innerHTML = `<span class="pin-dot"></span><span class="pin-label"></span>`
      el.querySelector('.pin-label')!.textContent = text
      markers.current.push(new maplibregl.Marker({ element: el, anchor: 'left', offset: [-8, 0] }).setLngLat(lngLat).addTo(map))
    }
    pin('pin-origin', plan.request.origin.label, [plan.request.origin.lon, plan.request.origin.lat])
    pin('pin-dest', plan.request.destination.label, [plan.request.destination.lon, plan.request.destination.lat])

    // Route shields, staggered along each route so they don't collide
    geos.forEach((g, i) => {
      const c = g.route.geometry.coordinates
      const at = c[Math.floor(c.length * [0.38, 0.55, 0.7][i % 3])]
      const el = document.createElement('button')
      el.className = 'shield'
      el.dataset.route = g.route.id
      el.setAttribute('aria-label', `Select route ${g.route.id}`)
      el.innerHTML = `<svg viewBox="0 0 40 44" width="34" height="37" aria-hidden="true"><path d="M4 4h32c0 6 2 9 2 15 0 12-9 19-18 23C11 38 2 31 2 19 2 13 4 10 4 4z"/></svg><span>${g.route.id}</span>`
      el.addEventListener('click', (ev) => {
        ev.stopPropagation()
        onSelectRef.current(g.route.id)
      })
      markers.current.push(new maplibregl.Marker({ element: el }).setLngLat(at).addTo(map))
    })

    // Trucks — one per route; the selected one leads, the others ghost along.
    geos.forEach((g) => {
      const el = document.createElement('div')
      el.className = 'truck'
      el.innerHTML = `<div class="truck-rot">${TRUCK_SVG}</div><div class="truck-tag"></div>`
      const marker = new maplibregl.Marker({ element: el }).setLngLat(g.route.geometry.coordinates[0]).addTo(map)
      trucks.current.set(g.route.id, { marker, el })
    })

    // Camera, then the reveal
    const b = new maplibregl.LngLatBounds()
    plan.routes.forEach((r) => r.geometry.coordinates.forEach((c) => b.extend(c)))
    map.fitBounds(b, { padding: padRef.current, duration: 1400, essential: true })

    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    const start = performance.now() + (reduced ? -1e6 : 500)
    let raf = 0
    const animate = (now: number) => {
      let done = true
      ordered.forEach((g, i) => {
        const t = Math.max(0, Math.min(1, (now - start - i * 260) / 1500))
        const e = 1 - Math.pow(1 - t, 3)
        if (t < 1) done = false
        if (!map.getLayer(`route-line-${g.route.id}`)) return
        map.setPaintProperty(`route-line-${g.route.id}`, 'line-gradient', gradientExpr(g.stops, e) as never)
        map.setPaintProperty(`route-glow-${g.route.id}`, 'line-gradient', gradientExpr(g.stops, e) as never)
      })
      if (!done) raf = requestAnimationFrame(animate)
      else {
        applySelection()
        updateTrucks()
      }
    }
    raf = requestAnimationFrame(animate)
    applySelection()
    updateTrucks()
    return () => {
      cancelAnimationFrame(raf)
      handlers.forEach(([type, layer, fn]) => map.off(type as 'click', layer, fn))
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [plan, ready])

  const onSelectRef = useRef(onSelect)
  onSelectRef.current = onSelect
  const onHoverRef = useRef(onHover)
  onHoverRef.current = onHover
  const padRef = useRef(padding)
  padRef.current = padding

  // --- selection styling ---------------------------------------------------------
  function applySelection() {
    const map = mapRef.current
    if (!map || !plan) return
    const sel = live.current.selectedId
    for (const r of plan.routes) {
      const on = r.id === sel
      if (!map.getLayer(`route-line-${r.id}`)) continue
      map.setPaintProperty(`route-line-${r.id}`, 'line-width', on ? 6 : 3)
      map.setPaintProperty(`route-line-${r.id}`, 'line-opacity', on ? 1 : 0.42)
      map.setPaintProperty(`route-glow-${r.id}`, 'line-opacity', on ? 0.55 : 0)
      map.setPaintProperty(`route-casing-${r.id}`, 'line-opacity', on ? 0.85 : 0.4)
      map.setPaintProperty(`route-casing-${r.id}`, 'line-width', on ? 11 : 6)
      if (on) {
        map.moveLayer(`route-casing-${r.id}`)
        map.moveLayer(`route-glow-${r.id}`)
        map.moveLayer(`route-line-${r.id}`)
        map.moveLayer(`route-hit-${r.id}`)
      }
    }
    for (const l of ['cp-halo', 'cp-dot', 'cp-focus']) if (map.getLayer(l)) map.moveLayer(l)
    if (map.getLayer('cp-dot')) {
      const isSel = ['==', ['get', 'route'], sel ?? '']
      map.setPaintProperty('cp-dot', 'circle-opacity', ['case', isSel, 1, 0] as never)
      map.setPaintProperty('cp-dot', 'circle-stroke-opacity', ['case', isSel, 1, 0] as never)
      map.setPaintProperty('cp-halo', 'circle-opacity', ['case', isSel, 0.55, 0] as never)
    }
    document.querySelectorAll<HTMLElement>('.shield').forEach((el) => {
      el.dataset.selected = String(el.dataset.route === sel)
    })
    trucks.current.forEach((t, id) => {
      t.el.dataset.selected = String(id === sel)
      t.el.style.zIndex = id === sel ? '3' : '1'
    })
  }
  useEffect(applySelection, [selectedId, plan, ready]) // eslint-disable-line react-hooks/exhaustive-deps

  // --- checkpoint focus ring (hover from map or trip log) -------------------------
  useEffect(() => {
    const map = mapRef.current
    if (!map || !map.getLayer('cp-focus')) return
    map.setFilter(
      'cp-focus',
      hover ? ['all', ['==', ['get', 'route'], hover.routeId], ['==', ['get', 'index'], hover.index]] : ['==', ['get', 'index'], -99],
    )
  }, [hover, plan])

  // --- trucks + heat field follow the scrubber ------------------------------------
  function updateTrucks() {
    if (!plan) return
    const secs = clock.get() * 3600
    for (const r of plan.routes) {
      const t = trucks.current.get(r.id)
      if (!t) continue
      const p = positionAt(r, secs)
      t.marker.setLngLat([p.lon, p.lat])
      ;(t.el.firstElementChild as HTMLElement).style.transform = `rotate(${p.bearing}deg)`
      const cp = r.checkpoints.reduce((a, b) => (Math.abs(b.mile - p.mile) < Math.abs(a.mile - p.mile) ? b : a))
      t.el.style.setProperty('--risk', levelColor(cp.risk?.level))
      const tag = t.el.lastElementChild as HTMLElement
      tag.textContent = p.arrived ? `Route ${r.id} arrived` : `Route ${r.id}, mile ${Math.round(p.mile)}`
    }
  }

  function updateHeat() {
    const map = mapRef.current
    const { field: f, metric: m, showHeat: show } = live.current
    if (!map || !f) return
    f.prepare(clock.get(), m)
    if (!show) return
    f.paint()
    const src = map.getSource('heat') as CanvasSource | undefined
    if (src) {
      src.play()
      requestAnimationFrame(() => requestAnimationFrame(() => (clock.playing ? null : src.pause())))
    }
  }

  useEffect(() => {
    if (!ready) return
    const unsub = clock.subscribe(() => {
      updateTrucks()
      updateHeat()
    })
    return () => {
      unsub()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, plan])

  // --- heat layer lifecycle ---------------------------------------------------------
  useEffect(() => {
    const map = mapRef.current
    if (!map || !ready) return
    if (map.getLayer('heat')) map.removeLayer('heat')
    if (map.getSource('heat')) map.removeSource('heat')
    particles.current?.setField(field)
    if (!field) return
    field.prepare(clock.get(), metric)
    field.paint()
    map.addSource('heat', { type: 'canvas', canvas: field.canvas, coordinates: field.coordinates(), animate: false })
    const before = plan?.routes.map((r) => `route-casing-${r.id}`).find((l) => map.getLayer(l))
    map.addLayer(
      { id: 'heat', type: 'raster', source: 'heat', paint: { 'raster-opacity': 0, 'raster-resampling': 'linear', 'raster-fade-duration': 0 } },
      before,
    )
    // fade in
    let raf = 0
    const t0 = performance.now()
    const fade = (now: number) => {
      const t = Math.max(0, Math.min(1, (now - t0) / 900))
      if (map.getLayer('heat')) map.setPaintProperty('heat', 'raster-opacity', showHeat ? t : 0)
      if (t < 1) raf = requestAnimationFrame(fade)
    }
    raf = requestAnimationFrame(fade)
    return () => cancelAnimationFrame(raf)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [field, ready])

  useEffect(() => {
    const map = mapRef.current
    if (!map || !map.getLayer('heat')) return
    map.setPaintProperty('heat', 'raster-opacity', showHeat ? 1 : 0)
    updateHeat()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showHeat, metric])

  useEffect(() => {
    const p = particles.current
    if (!p) return
    if (showWind && field) p.start()
    else p.stop()
  }, [showWind, field, ready])

  // Refit when side panels open/close
  useEffect(() => {
    const map = mapRef.current
    if (!map || !plan) return
    const b = new maplibregl.LngLatBounds()
    plan.routes.forEach((r) => r.geometry.coordinates.forEach((c) => b.extend(c)))
    map.fitBounds(b, { padding, duration: 700 })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [padding.left, padding.right, padding.bottom, padding.top])

  // --- tooltip ----------------------------------------------------------------------
  let tip: { cp: Checkpoint; routeId: string; x: number; y: number } | null = null
  if (hover && plan && mapRef.current) {
    const r = plan.routes.find((x) => x.id === hover.routeId)
    const cp = r?.checkpoints[hover.index]
    if (cp) {
      const pt = mapRef.current.project([cp.lon, cp.lat])
      tip = { cp, routeId: hover.routeId, x: pt.x, y: pt.y }
    }
  }

  return (
    <div className="map-wrap">
      <div ref={container} className="map" />
      <canvas ref={windCanvas} className="wind-canvas" aria-hidden="true" />
      {tip && <CheckpointTip {...tip} loadNote={plan!.request.load_lb} />}
    </div>
  )
}

function CheckpointTip({ cp, routeId, x, y }: { cp: Checkpoint; routeId: string; x: number; y: number; loadNote: number }) {
  const w = cp.weather
  const lvl = cp.risk?.level
  return (
    <div className="tip" style={{ transform: `translate(${Math.round(x)}px, ${Math.round(y)}px)`, ['--risk' as string]: levelColor(lvl) }}>
      <div className="tip-head">
        <span className="tip-level">{levelLabel(lvl)}</span>
        <span className="tip-where">Route {routeId}, mile {Math.round(cp.mile)}</span>
      </div>
      <div className="tip-eta">Truck arrives {fmtClock(cp.eta)}</div>
      {w ? (
        <dl className="tip-grid">
          <div><dt>Wind</dt><dd>{Math.round(w.wind_mph)} mph {compass(w.wind_dir)}</dd></div>
          <div><dt>Gusts</dt><dd>{Math.round(w.gust_mph)} mph</dd></div>
          <div><dt>Rain</dt><dd>{w.rain_in.toFixed(2)} in/hr</dd></div>
          <div><dt>Snow</dt><dd>{w.snow_in.toFixed(1)} in/hr</dd></div>
        </dl>
      ) : (
        <p className="tip-note">Arrival is beyond the forecast range.</p>
      )}
      {cp.risk?.load_escalated && <p className="tip-note">Raised by the load-weight wind rule.</p>}
      {cp.risk && cp.risk.drivers.length > 0 && (
        <p className="tip-note">Driven by {cp.risk.drivers.join(' and ')}.</p>
      )}
    </div>
  )
}
