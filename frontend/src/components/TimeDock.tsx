import { useState } from 'react'
import { clock, useClock, usePlaying } from '../lib/clock'
import { fmtDayClock, fmtDayHour, levelColor, levelLabel } from '../lib/risk'
import type { Metric, Plan, ScanSlot } from '../lib/types'

type Props = {
  plan: Plan
  selectedId: string | null
  metric: Metric
  setMetric: (m: Metric) => void
  showHeat: boolean
  setShowHeat: (v: boolean) => void
  showWind: boolean
  setShowWind: (v: boolean) => void
  heatLoading: boolean
  heatError: string | null
  onReplan: (departureIso: string) => void
}

const METRICS: { key: Metric; label: string }[] = [
  { key: 'risk', label: 'Risk' },
  { key: 'wind', label: 'Wind' },
  { key: 'rain', label: 'Rain' },
  { key: 'snow', label: 'Snow' },
]

export default function TimeDock(p: Props) {
  const hour = useClock()
  const playing = usePlaying()
  const [slot, setSlot] = useState<ScanSlot | null>(null)
  const dep = new Date(p.plan.request.departure).getTime()
  const now = new Date(dep + hour * 3600_000)
  const route = p.plan.routes.find((r) => r.id === p.selectedId)
  const tripH = route ? route.summary.duration_s / 3600 : 0
  const scan = p.plan.departure_scan
  const maxScanRisk = Math.max(1, ...scan.slots.map((s) => s.severe_mi + s.no_travel_mi * 2 + s.high_mi * 0.4))

  return (
    <section className="dock" aria-label="Forecast timeline">
      <div className="dock-row">
        <button
          className="play"
          onClick={() => (playing ? clock.pause() : clock.play())}
          aria-label={playing ? 'Pause forecast playback' : 'Play forecast'}
        >
          {playing ? (
            <svg viewBox="0 0 20 20" width="18" height="18"><rect x="4" y="3" width="4" height="14" rx="1" /><rect x="12" y="3" width="4" height="14" rx="1" /></svg>
          ) : (
            <svg viewBox="0 0 20 20" width="18" height="18"><path d="M5 3l12 7-12 7z" /></svg>
          )}
        </button>
        <div className="dock-time">
          <span className="dock-clock">{fmtDayClock(now)}</span>
          <span className="dock-offset">{hour < 0.05 ? 'at departure' : `${hour.toFixed(1)} h after departure`}</span>
        </div>
        <div className="seg seg-small" role="radiogroup" aria-label="Map layer">
          {METRICS.map((m) => (
            <button key={m.key} role="radio" aria-checked={p.metric === m.key} className={p.metric === m.key ? 'on' : ''} onClick={() => p.setMetric(m.key)}>
              {m.label}
            </button>
          ))}
        </div>
        <div className="toggles">
          <label className="toggle"><input type="checkbox" checked={p.showHeat} onChange={(e) => p.setShowHeat(e.target.checked)} /><span>Weather field</span></label>
          <label className="toggle"><input type="checkbox" checked={p.showWind} onChange={(e) => p.setShowWind(e.target.checked)} /><span>Wind flow</span></label>
        </div>
        {p.heatLoading && <span className="dock-status">Loading corridor forecast…</span>}
        {p.heatError && <span className="dock-status dock-err">{p.heatError}</span>}
      </div>

      <div className="scrub">
        <div className="scan" aria-label="Best route for each departure time">
          {scan.slots.map((s) => {
            const weight = (s.severe_mi + s.no_travel_mi * 2 + s.high_mi * 0.4) / maxScanRisk
            const safest = s.offset_h === scan.safest_offset_h
            return (
              <button
                key={s.offset_h}
                className={`scan-bar ${safest ? 'safest' : ''} ${slot?.offset_h === s.offset_h ? 'on' : ''}`}
                style={{
                  left: `${(s.offset_h / 48) * 100}%`,
                  ['--h' as string]: `${18 + weight * 82}%`,
                  ['--c' as string]: levelColor(s.max_level),
                }}
                onClick={() => setSlot(slot?.offset_h === s.offset_h ? null : s)}
                aria-label={`Leave ${fmtDayHour(s.departure)}: worst ${levelLabel(s.max_level)}`}
              />
            )
          })}
          <span className="scan-caption">If you left later</span>
        </div>
        <div className="track">
          {route && (
            <span
              className="trip-span"
              style={{ width: `${Math.min(100, (tripH / 48) * 100)}%` }}
              title={`Route ${route.id} drive time`}
            />
          )}
          {Array.from({ length: 9 }, (_, i) => i * 6).map((h) => (
            <span key={h} className="tick" style={{ left: `${(h / 48) * 100}%` }}>
              <span>{h === 0 ? 'Depart' : fmtDayHour(dep + h * 3600_000)}</span>
            </span>
          ))}
          <input
            type="range"
            min={0}
            max={48}
            step={0.05}
            value={hour}
            aria-label="Forecast hour after departure"
            aria-valuetext={fmtDayClock(now)}
            onChange={(e) => {
              clock.pause()
              clock.set(Number(e.target.value))
            }}
          />
        </div>
      </div>

      {slot && (
        <div className="slot-pop" style={{ left: `clamp(120px, ${(slot.offset_h / 48) * 100}%, calc(100% - 120px))` }}>
          <p className="slot-title">Leave {fmtDayHour(slot.departure)}</p>
          <p>
            Best is Route {slot.best_route_id}: {slot.no_travel_mi > 0 ? `${slot.no_travel_mi} mi No Travel, ` : ''}
            {slot.severe_mi} mi Severe, {slot.high_mi} mi High.
          </p>
          {slot.offset_h === scan.safest_offset_h && <p className="slot-best">Safest departure in the next 48 hours.</p>}
          <div className="slot-actions">
            {slot.offset_h > 0 && (
              <button className="btn-small" onClick={() => { p.onReplan(slot.departure); setSlot(null) }}>
                Re-plan for this time
              </button>
            )}
            <button className="btn-ghost" onClick={() => setSlot(null)}>Close</button>
          </div>
        </div>
      )}
    </section>
  )
}
