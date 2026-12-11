import { fmtClock, fmtDuration, fmtMiles, LEVELS, levelColor } from '../lib/risk'
import type { Plan, Route } from '../lib/types'

type Props = { plan: Plan; selectedId: string | null; onSelect: (id: string) => void }

export default function RouteBoard({ plan, selectedId, onSelect }: Props) {
  const routes = [...plan.routes].sort((a, b) => a.rank - b.rank)
  return (
    <section className="board" aria-label="Route options">
      {plan.recommendation.advisory && <p className="advisory">{plan.recommendation.advisory}</p>}
      {routes.map((r, i) => (
        <RouteCard
          key={r.id}
          route={r}
          index={i}
          selected={r.id === selectedId}
          onSelect={() => onSelect(r.id)}
          reasons={r.recommended ? plan.recommendation.reasons : undefined}
        />
      ))}
    </section>
  )
}

function RouteCard({ route, index, selected, onSelect, reasons }: {
  route: Route; index: number; selected: boolean; onSelect: () => void; reasons?: string[]
}) {
  const s = route.summary
  const total = s.distance_mi || 1
  return (
    <button
      className={`card ${route.recommended ? 'card-rec' : ''}`}
      aria-pressed={selected}
      onClick={onSelect}
      style={{ ['--i' as string]: index }}
    >
      {route.recommended && <div className="rec-plate">Safest route</div>}
      <div className="card-top">
        <span className="card-shield" aria-hidden="true">
          <svg viewBox="0 0 40 44"><path d="M4 4h32c0 6 2 9 2 15 0 12-9 19-18 23C11 38 2 31 2 19 2 13 4 10 4 4z" /></svg>
          <span>{route.id}</span>
        </span>
        <div className="card-title">
          <span className="card-name">{route.name}</span>
          <span className="card-sub">
            {fmtMiles(s.distance_mi)} mi, {fmtDuration(s.duration_s)}, arrives {fmtClock(route.arrival)}
          </span>
        </div>
        <span className="card-rank" aria-label={`Rank ${route.rank}`}>{route.rank}</span>
      </div>

      {/* Strip map: the route laid out start → finish, coloured by checkpoint risk */}
      <div className="strip" role="img" aria-label={`Risk along route ${route.id}`}>
        {route.checkpoints.map((cp) => (
          <span
            key={cp.index}
            style={{ flexGrow: cp.owned_mi / total, background: levelColor(cp.risk?.level) }}
          />
        ))}
      </div>

      <dl className="tally">
        {LEVELS.slice(1).map((l) => (
          <div key={l.key} className={s.miles_by_level[l.key] > 0 ? 'has' : ''} style={{ ['--c' as string]: l.color }}>
            <dt>{l.label}</dt>
            <dd>{fmtMiles(s.miles_by_level[l.key])}<small> mi</small></dd>
          </div>
        ))}
        <div className="avg">
          <dt>Avg risk</dt>
          <dd>{s.avg_risk.toFixed(2)}</dd>
        </div>
      </dl>

      {reasons && reasons.length > 0 && (
        <ul className="reasons">
          {reasons.map((r) => <li key={r}>{r.charAt(0).toUpperCase() + r.slice(1)}.</li>)}
        </ul>
      )}
      {s.unknown_mi > 0 && <p className="card-note">{fmtMiles(s.unknown_mi)} mi are past the forecast range.</p>}
    </button>
  )
}
