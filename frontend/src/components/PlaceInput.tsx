import { useEffect, useId, useRef, useState } from 'react'
import { geocode } from '../lib/api'
import type { Place } from '../lib/types'

type Props = {
  label: string
  value: Place | null
  onChange: (p: Place | null) => void
  placeholder: string
  error?: string
  marker: 'origin' | 'dest'
}

export default function PlaceInput({ label, value, onChange, placeholder, error, marker }: Props) {
  const id = useId()
  const [text, setText] = useState(value?.label ?? '')
  const [results, setResults] = useState<Place[]>([])
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(0)
  const [busy, setBusy] = useState(false)
  const [lookupError, setLookupError] = useState<string | null>(null)
  const abort = useRef<AbortController | null>(null)

  useEffect(() => {
    setText(value?.label ?? '')
  }, [value])

  useEffect(() => {
    if (!open) return
    const q = text.trim()
    if (q.length < 2 || q === value?.label) {
      setResults([])
      return
    }
    const t = setTimeout(() => {
      abort.current?.abort()
      const ctrl = new AbortController()
      abort.current = ctrl
      setBusy(true)
      geocode(q, ctrl.signal)
        .then((r) => {
          setResults(r)
          setActive(0)
          setLookupError(null)
        })
        .catch((e) => {
          if (e?.name !== 'AbortError') setLookupError(e.message)
        })
        .finally(() => setBusy(false))
    }, 220)
    return () => clearTimeout(t)
  }, [text, open, value?.label])

  const choose = (p: Place) => {
    onChange(p)
    setText(p.label)
    setOpen(false)
    setResults([])
  }

  const listId = `${id}-list`
  const showList = open && (results.length > 0 || busy || lookupError)

  return (
    <div className={`field place place-${marker}`}>
      <label htmlFor={id}>{label}</label>
      <div className="place-box">
        <span className="place-marker" aria-hidden="true" />
        <input
          id={id}
          role="combobox"
          aria-expanded={!!showList}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-invalid={!!error}
          autoComplete="off"
          value={text}
          placeholder={placeholder}
          onChange={(e) => {
            setText(e.target.value)
            setOpen(true)
            if (value) onChange(null)
          }}
          onFocus={() => setOpen(true)}
          onBlur={() => setTimeout(() => setOpen(false), 150)}
          onKeyDown={(e) => {
            if (!results.length) return
            if (e.key === 'ArrowDown') {
              e.preventDefault()
              setActive((a) => (a + 1) % results.length)
            } else if (e.key === 'ArrowUp') {
              e.preventDefault()
              setActive((a) => (a - 1 + results.length) % results.length)
            } else if (e.key === 'Enter') {
              e.preventDefault()
              choose(results[active])
            } else if (e.key === 'Escape') setOpen(false)
          }}
        />
        {busy && <span className="place-spin" aria-hidden="true" />}
      </div>
      {showList && (
        <ul className="place-list" id={listId} role="listbox">
          {lookupError && <li className="place-empty">{lookupError}</li>}
          {!lookupError && busy && !results.length && <li className="place-empty">Searching…</li>}
          {results.map((p, i) => (
            <li
              key={`${p.lat},${p.lon},${i}`}
              role="option"
              aria-selected={i === active}
              onMouseDown={(e) => {
                e.preventDefault()
                choose(p)
              }}
              onMouseEnter={() => setActive(i)}
            >
              <strong>{p.label}</strong>
              {p.detail && <span>{p.detail}</span>}
            </li>
          ))}
        </ul>
      )}
      {error && <p className="field-error">{error}</p>}
    </div>
  )
}
