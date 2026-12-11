import type { PlanInput } from '../lib/types'
import PlaceInput from './PlaceInput'

const MAX_LOAD = 80_000

const SAMPLES = [
  { from: { label: 'Dallas', lat: 32.7767, lon: -96.797, detail: 'Texas' }, to: { label: 'Denver', lat: 39.7392, lon: -104.9903, detail: 'Colorado' } },
  { from: { label: 'Chicago', lat: 41.8781, lon: -87.6298, detail: 'Illinois' }, to: { label: 'Atlanta', lat: 33.749, lon: -84.388, detail: 'Georgia' } },
  { from: { label: 'Salt Lake City', lat: 40.7608, lon: -111.891, detail: 'Utah' }, to: { label: 'Kansas City', lat: 39.0997, lon: -94.5786, detail: 'Missouri' } },
]

type Props = {
  input: PlanInput
  setInput: (fn: (p: PlanInput) => PlanInput) => void
  onSubmit: () => void
  busy: boolean
  errors: Record<string, string>
  compact: boolean
  onExpand: () => void
}

export default function PlanPanel({ input, setInput, onSubmit, busy, errors, compact, onExpand }: Props) {
  if (compact) {
    return (
      <div className="ticket">
        <div className="ticket-route">
          <span className="ticket-from">{input.origin?.label}</span>
          <svg viewBox="0 0 40 10" width="40" height="10" aria-hidden="true"><path d="M0 5h34M30 1l5 4-5 4" fill="none" stroke="currentColor" strokeWidth="1.5" /></svg>
          <span className="ticket-to">{input.destination?.label}</span>
        </div>
        <div className="ticket-meta">
          <span>{new Date(input.departure).toLocaleString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' })}</span>
          <span>{input.load_lb.toLocaleString()} lb</span>
          <span>every {input.interval_mi} mi</span>
        </div>
        <button className="btn-ghost" onClick={onExpand}>Edit trip</button>
      </div>
    )
  }

  const pct = (input.load_lb / MAX_LOAD) * 100
  const loadBand = input.load_lb > 40_000 ? 'heavy' : input.load_lb > 30_000 ? 'mid' : 'light'

  return (
    <form
      className="plan-form"
      onSubmit={(e) => {
        e.preventDefault()
        onSubmit()
      }}
    >
      <PlaceInput
        label="From"
        marker="origin"
        placeholder="City, address or depot"
        value={input.origin}
        onChange={(p) => setInput((s) => ({ ...s, origin: p }))}
        error={errors.origin}
      />
      <PlaceInput
        label="To"
        marker="dest"
        placeholder="Where the load is going"
        value={input.destination}
        onChange={(p) => setInput((s) => ({ ...s, destination: p }))}
        error={errors.destination}
      />

      <div className="samples" aria-label="Sample trips">
        {SAMPLES.map((s) => (
          <button
            type="button"
            key={s.from.label}
            onClick={() => setInput((p) => ({ ...p, origin: s.from, destination: s.to }))}
          >
            {s.from.label} to {s.to.label}
          </button>
        ))}
      </div>

      <div className="field">
        <label htmlFor="departure">Departure</label>
        <input
          id="departure"
          type="datetime-local"
          value={input.departure}
          onChange={(e) => setInput((s) => ({ ...s, departure: e.target.value }))}
          aria-invalid={!!errors.departure}
        />
        {errors.departure && <p className="field-error">{errors.departure}</p>}
      </div>

      <div className="field">
        <div className="load-head">
          <label htmlFor="load">Load weight</label>
          <span className="load-value">
            <input
              aria-label="Load weight in pounds"
              type="number"
              min={0}
              max={120000}
              step={500}
              value={input.load_lb}
              onChange={(e) => setInput((s) => ({ ...s, load_lb: Math.max(0, Number(e.target.value) || 0) }))}
            />
            lb
          </span>
        </div>
        <div className={`trailer trailer-${loadBand}`} style={{ ['--fill' as string]: `${Math.min(100, pct)}%` }}>
          <div className="trailer-body"><div className="trailer-fill" /></div>
          <span className="trailer-mark" style={{ left: `${(30_000 / MAX_LOAD) * 100}%` }} />
          <span className="trailer-mark" style={{ left: `${(40_000 / MAX_LOAD) * 100}%` }} />
          <input
            id="load"
            type="range"
            min={0}
            max={MAX_LOAD}
            step={500}
            value={Math.min(MAX_LOAD, input.load_lb)}
            onChange={(e) => setInput((s) => ({ ...s, load_lb: Number(e.target.value) }))}
          />
        </div>
        <p className="load-note">
          {loadBand === 'heavy'
            ? 'Over 40,000 lb: 35–44 mph wind counts as Severe, 45 mph and up means No Travel.'
            : loadBand === 'mid'
              ? 'Over 30,000 lb: wind of 45 mph and up means No Travel.'
              : 'Standard wind limits apply at this weight.'}
        </p>
        {errors.load_lb && <p className="field-error">{errors.load_lb}</p>}
      </div>

      <fieldset className="field interval">
        <legend>Check the weather every</legend>
        <div className="seg">
          {([10, 25, 50] as const).map((v) => (
            <label key={v} className={input.interval_mi === v ? 'on' : ''}>
              <input
                type="radio"
                name="interval"
                value={v}
                checked={input.interval_mi === v}
                onChange={() => setInput((s) => ({ ...s, interval_mi: v }))}
              />
              {v} mi
            </label>
          ))}
        </div>
      </fieldset>

      {errors._ && <p className="form-error" role="alert">{errors._}</p>}

      <button className="btn-go" type="submit" disabled={busy}>
        <span>{busy ? 'Planning routes…' : 'Plan routes'}</span>
      </button>
    </form>
  )
}
