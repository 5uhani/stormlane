import type { Heatmap, Place, Plan } from './types'

const BASE = (import.meta.env.VITE_API_BASE as string | undefined) ?? ''

export class ApiError extends Error {
  fields?: Record<string, unknown>
  constructor(message: string, fields?: Record<string, unknown>) {
    super(message)
    this.fields = fields
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response
  try {
    res = await fetch(BASE + path, {
      ...init,
      headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
    })
  } catch {
    throw new ApiError('Can’t reach the Stormlane server. Check your connection and try again.')
  }
  const body = await res.json().catch(() => ({}))
  if (!res.ok) throw new ApiError(body.error ?? `Request failed (${res.status}).`, body.fields)
  return body as T
}

export function geocode(q: string, signal?: AbortSignal): Promise<Place[]> {
  return request<{ results: Place[] }>(`/api/geocode?q=${encodeURIComponent(q)}`, { signal }).then(
    (r) => r.results,
  )
}

export type PlanBody = {
  origin: Place
  destination: Place
  departure: string
  load_lb: number
  interval_mi: number
}

export function plan(body: PlanBody): Promise<Plan> {
  return request<Plan>('/api/plan', { method: 'POST', body: JSON.stringify(body) })
}

export function heatmap(body: {
  lines: [number, number][][]
  departure: string
  load_lb: number
}): Promise<Heatmap> {
  return request<Heatmap>('/api/heatmap', { method: 'POST', body: JSON.stringify(body) })
}
