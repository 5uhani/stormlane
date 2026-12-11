import { useEffect, useRef } from 'react'
import { clock, useClock } from '../lib/clock'
import { compass, fmtClock, levelColor, levelLabel, toIndex } from '../lib/risk'
import type { Route } from '../lib/types'
import type { HoverRef } from '../map/MapView'

type Props = {
  route: Route
  hover: HoverRef
  onHover: (h: HoverRef) => void
  onClose: () => void
}

function Meter({ label, index, text }: { label: string; index: number; text: string }) {
  const lvl = Math.min(4, Math.floor(index))
  return (
    <div className="meter" title={`${label}: ${text}`}>
      <span className="meter-label">{label}</span>
      <span className="meter-bar"><span style={{ width: `${Math.max(3, (index / 4) * 100)}%`, background: levelColor(lvl) }} /></span>
      <span className="meter-val">{text}</span>
    </div>
  )
}

export default function TripLog({ route, hover, onHover, onClose }: Props) {
  const hour = useClock()
  const list = useRef<HTMLOListElement>(null)
  const secs = hour * 3600
  // The checkpoint the selected truck has most recently passed.
  let current = 0
  route.checkpoints.forEach((cp, i) => {
    if (cp.eta_s <= secs) current = i
  })

  useEffect(() => {
    if (!clock.playing) return
    const el = list.current?.children[current] as HTMLElement | undefined
    el?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  }, [current])

  return (
    <aside className="log" aria-label={`Checkpoints on route ${route.id}`}>
      <header className="log-head">
        <div>
          <h2>Route {route.id} checkpoints</h2>
          <p>{route.checkpoints.length} weather checks, each at the truck’s arrival time</p>
        </div>
        <button className="btn-icon" onClick={onClose} aria-label="Close checkpoint list">
          <svg viewBox="0 0 16 16" width="14" height="14"><path d="M3 3l10 10M13 3L3 13" stroke="currentColor" strokeWidth="1.8" /></svg>
        </button>
      </header>
      <ol className="log-list" ref={list}>
        {route.checkpoints.map((cp, i) => {
          const w = cp.weather
          const isHover = hover?.routeId === route.id && hover.index === cp.index
          return (
            <li
              key={cp.index}
              className={`${i === current ? 'now' : ''} ${i < current ? 'passed' : ''} ${isHover ? 'hover' : ''}`}
              style={{ ['--risk' as string]: levelColor(cp.risk?.level) }}
              onMouseEnter={() => onHover({ routeId: route.id, index: cp.index })}
              onMouseLeave={() => onHover(null)}
            >
              <button
                onClick={() => {
                  clock.pause()
                  clock.set(cp.eta_s / 3600)
                }}
                onFocus={() => onHover({ routeId: route.id, index: cp.index })}
                aria-label={`Mile ${Math.round(cp.mile)}, ${levelLabel(cp.risk?.level)}, arrive ${fmtClock(cp.eta)}. Jump the timeline here.`}
              >
                <span className="log-mile">{Math.round(cp.mile)}<small>mi</small></span>
                <span className="log-main">
                  <span className="log-line">
                    <span className="log-level">{levelLabel(cp.risk?.level)}</span>
                    <span className="log-eta">{fmtClock(cp.eta)}</span>
                  </span>
                  {w ? (
                    <span className="meters">
                      <Meter label="Wind" index={toIndex(w.wind_mph, 'wind')} text={`${Math.round(w.wind_mph)} ${compass(w.wind_dir)}`} />
                      <Meter label="Rain" index={toIndex(w.rain_in, 'rain')} text={w.rain_in.toFixed(2)} />
                      <Meter label="Snow" index={toIndex(w.snow_in, 'snow')} text={w.snow_in.toFixed(1)} />
                    </span>
                  ) : (
                    <span className="log-note">Beyond forecast range</span>
                  )}
                  {cp.risk?.load_escalated && <span className="log-note">Load rule raised wind risk</span>}
                </span>
              </button>
            </li>
          )
        })}
      </ol>
    </aside>
  )
}
