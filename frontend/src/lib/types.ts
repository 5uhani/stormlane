export type Place = { label: string; lat: number; lon: number; detail?: string }

export type Weather = {
  wind_mph: number
  gust_mph: number
  wind_dir: number
  rain_in: number
  snow_in: number
}

export type RiskInfo = {
  level: number
  label: string
  wind_level: number
  rain_level: number
  snow_level: number
  load_escalated: boolean
  drivers: string[]
}

export type Checkpoint = {
  index: number
  mile: number
  lon: number
  lat: number
  eta: string
  eta_s: number
  owned_mi: number
  weather: Weather | null
  risk: RiskInfo | null
}

export type LevelKey = 'low' | 'moderate' | 'high' | 'severe' | 'no_travel'

export type RouteSummary = {
  miles_by_level: Record<LevelKey, number>
  unknown_mi: number
  avg_risk: number
  max_level: number | null
  duration_s: number
  distance_mi: number
  drivers: Record<'wind' | 'rain' | 'snow', number>
}

export type Route = {
  id: string
  name: string
  roads: string[]
  source: string
  rank: number
  recommended: boolean
  arrival: string
  summary: RouteSummary
  geometry: { coordinates: [number, number][]; miles: number[]; seconds: number[] }
  checkpoints: Checkpoint[]
}

export type ScanSlot = {
  offset_h: number
  departure: string
  best_route_id: string
  max_level: number | null
  avg_risk: number
  no_travel_mi: number
  severe_mi: number
  high_mi: number
  unknown_mi: number
}

export type Plan = {
  demo: boolean
  request: {
    origin: Place
    destination: Place
    departure: string
    load_lb: number
    interval_mi: number
    truck_speed_factor: number
  }
  routes: Route[]
  recommendation: { route_id: string; reasons: string[]; advisory: string | null }
  departure_scan: { step_h: number; slots: ScanSlot[]; safest_offset_h: number }
}

export type Heatmap = {
  bounds: { west: number; east: number; north: number; south: number }
  nx: number
  ny: number
  t0: number
  hours: number
  corridor_mi: number
  distance_mi: number[]
  cells: number[]
  layers: {
    risk: number[][]
    wind_mph: number[][]
    wind_dir: number[][]
    rain_in: number[][]
    snow_in: number[][]
  }
}

export type PlanInput = {
  origin: Place | null
  destination: Place | null
  departure: string // datetime-local value
  load_lb: number
  interval_mi: 10 | 25 | 50
}

export type Metric = 'risk' | 'wind' | 'rain' | 'snow'
