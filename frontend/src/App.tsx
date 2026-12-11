import { useCallback, useEffect, useMemo, useState } from 'react'
import PlanPanel from './components/PlanPanel'
import Radar from './components/Radar'
import RouteBoard from './components/RouteBoard'
import TimeDock from './components/TimeDock'
import TripLog from './components/TripLog'
import { ApiError, heatmap as fetchHeatmap, plan as fetchPlan } from './lib/api'
import { clock } from './lib/clock'
import { LEVELS } from './lib/risk'
import type { Metric, Plan, PlanInput } from './lib/types'
import { WeatherField } from './map/field'
import MapView, { type HoverRef, type Padding } from './map/MapView'

function toLocalInput(d: Date) {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}

function defaultDeparture() {
  const d = new Date(Date.now() + 60 * 60_000)
  d.setMinutes(Math.ceil(d.getMinutes() / 15) * 15, 0, 0)
  return toLocalInput(d)
}

function useWide() {
  const q = '(min-width: 980px)'
  const [wide, setWide] = useState(() => window.matchMedia(q).matches)
  useEffect(() => {
    const m = window.matchMedia(q)
    const on = () => setWide(m.matches)
    m.addEventListener('change', on)
    return () => m.removeEventListener('change', on)
  }, [])
  return wide
}

const METRIC_NOTE: Record<Metric, string> = {
  risk: 'Worst of wind, rain and snow, with load rules',
  wind: 'Sustained wind, banded at 25, 35, 45, 55 mph',
  rain: 'Rain rate, banded at 0.10, 0.25, 0.50, 1.00 in/hr',
  snow: 'Snowfall rate, banded at 0.5, 1, 2, 3 in/hr',
}

export default function App() {
  const [input, setInput] = useState<PlanInput>({
    origin: null,
    destination: null,
    departure: defaultDeparture(),
    load_lb: 42_000,
    interval_mi: 25,
  })
  const [plan, setPlan] = useState<Plan | null>(null)
  const [busy, setBusy] = useState(false)
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [hover, setHover] = useState<HoverRef>(null)
  const [field, setField] = useState<WeatherField | null>(null)
  const [heatLoading, setHeatLoading] = useState(false)
  const [heatError, setHeatError] = useState<string | null>(null)
  const [metric, setMetric] = useState<Metric>('risk')
  const [showHeat, setShowHeat] = useState(true)
  const [showWind, setShowWind] = useState(true)
  const [editing, setEditing] = useState(true)
  const [logOpen, setLogOpen] = useState(true)
  const wide = useWide()

  const submit = useCallback(
    async (override?: Partial<PlanInput>) => {
      const req = { ...input, ...override }
      const errs: Record<string, string> = {}
      if (!req.origin) errs.origin = 'Choose a starting place from the list.'
      if (!req.destination) errs.destination = 'Choose a destination from the list.'
      const dep = new Date(req.departure)
      if (Number.isNaN(dep.getTime())) errs.departure = 'Enter a departure date and time.'
      else if (dep.getTime() < Date.now() - 60 * 60_000) errs.departure = 'Departure is in the past. Pick a time from now onward.'
      setErrors(errs)
      if (Object.keys(errs).length) return

      setBusy(true)
      clock.pause()
      try {
        const result = await fetchPlan({
          origin: req.origin!,
          destination: req.destination!,
          departure: dep.toISOString(),
          load_lb: req.load_lb,
          interval_mi: req.interval_mi,
        })
        clock.set(0)
        setField(null)
        setPlan(result)
        setSelectedId(result.recommendation.route_id)
        setEditing(false)
        setLogOpen(true)
        // The corridor forecast loads second so routes appear quickly.
        setHeatLoading(true)
        setHeatError(null)
        fetchHeatmap({
          lines: result.routes.map((r) => {
            const c = r.geometry.coordinates
            const step = Math.max(1, Math.ceil(c.length / 1500))
            return c.filter((_, i) => i % step === 0 || i === c.length - 1)
          }),
          departure: result.request.departure,
          load_lb: result.request.load_lb,
        })
          .then((hm) => setField(new WeatherField(hm)))
          .catch((e: Error) => setHeatError(e.message))
          .finally(() => setHeatLoading(false))
      } catch (e) {
        const err = e as ApiError
        const fieldErrs: Record<string, string> = {}
        if (err.fields) {
          for (const [k, v] of Object.entries(err.fields)) {
            fieldErrs[k] = Array.isArray(v) ? String(v[0]) : typeof v === 'object' ? 'Check this value.' : String(v)
          }
        }
        setErrors({ ...fieldErrs, _: err.message })
        setEditing(true)
      } finally {
        setBusy(false)
      }
    },
    [input],
  )

  const replan = (iso: string) => {
    const departure = toLocalInput(new Date(iso))
    setInput((s) => ({ ...s, departure }))
    submit({ departure })
  }

  const selected = plan?.routes.find((r) => r.id === selectedId) ?? null
  const showLog = !!(plan && selected && logOpen)

  const padding = useMemo<Padding>(
    () =>
      wide
        ? { top: 60, left: 440, right: showLog ? 400 : 60, bottom: plan ? 210 : 60 }
        : { top: 30, left: 30, right: 30, bottom: 30 },
    [wide, showLog, plan],
  )

  return (
    <div className={`app ${plan ? 'has-plan' : ''} ${showLog ? 'log-open' : ''}`}>
      <MapView
        plan={plan}
        field={field}
        selectedId={selectedId}
        onSelect={setSelectedId}
        hover={hover}
        onHover={setHover}
        metric={metric}
        showHeat={showHeat}
        showWind={showWind}
        padding={padding}
      />

      <aside className="side">
        <header className="brand">
          <div className="brand-mark" aria-hidden="true">
            <span /><span /><span />
          </div>
          <div>
            <h1>Stormlane</h1>
            <p>Weather-aware routes for heavy trucks</p>
          </div>
          {plan?.demo && <span className="demo-badge" title="PROVIDER_MODE=demo: synthetic routes and weather">Demo data</span>}
        </header>

        <PlanPanel
          input={input}
          setInput={setInput}
          onSubmit={() => submit()}
          busy={busy}
          errors={errors}
          compact={!!plan && !editing}
          onExpand={() => setEditing(true)}
        />

        {plan && !editing && <RouteBoard plan={plan} selectedId={selectedId} onSelect={(id) => { setSelectedId(id); setLogOpen(true) }} />}
      </aside>

      {!plan && !busy && (
        <div className="empty">
          <p className="empty-title">Where your truck will be, and the weather when it gets there.</p>
          <p>Stormlane times every checkpoint on three routes and checks the forecast for that hour, then picks the safest.</p>
        </div>
      )}

      {plan && (
        <div className="legend" aria-label="Risk colours">
          <p className="legend-title">{METRIC_NOTE[metric]}</p>
          <ul>
            {LEVELS.map((l) => (
              <li key={l.key} style={{ ['--c' as string]: l.color }}>{l.label}</li>
            ))}
          </ul>
        </div>
      )}

      {showLog && selected && (
        <TripLog route={selected} hover={hover} onHover={setHover} onClose={() => setLogOpen(false)} />
      )}
      {plan && selected && !logOpen && (
        <button className="log-reopen" onClick={() => setLogOpen(true)}>Show checkpoints</button>
      )}

      {plan && (
        <TimeDock
          plan={plan}
          selectedId={selectedId}
          metric={metric}
          setMetric={setMetric}
          showHeat={showHeat}
          setShowHeat={setShowHeat}
          showWind={showWind}
          setShowWind={setShowWind}
          heatLoading={heatLoading}
          heatError={heatError}
          onReplan={replan}
        />
      )}

      {busy && <Radar interval={input.interval_mi} />}
    </div>
  )
}
