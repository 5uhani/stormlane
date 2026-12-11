# Stormlane

Weather-aware route planning for heavy trucks. Enter an origin, destination,
departure time and load weight. Stormlane finds three routes, works out when the
truck reaches each checkpoint, checks the forecast for that place at that hour,
scores the risk with the assessment's wind, rain, snow and load rules, and
recommends the safest route.

![Desktop: risk-coloured routes, weather field, wind flow, checkpoint log and forecast timeline](docs/screenshot-desktop.png)

> Screenshots were taken offline in demo mode, so the dark basemap tiles are
> missing. In live mode the field and routes sit over a CARTO Dark Matter map.

## What's in the UI

- **Routes that draw themselves.** Each of the three routes animates in, coloured
  segment by segment with the risk at its checkpoints, so you can see where the
  trouble is before reading any numbers.
- **Forecast timeline (0–48 h).** Scrub or press play. The weather field over the
  route corridor changes hour by hour (interpolated between hours), animated wind
  particles follow the forecast wind, and a truck drives each route on its
  real schedule. The selected route's truck leads; the other two follow faintly,
  so you can watch which one meets the storm.
- **Departure scan.** The bars above the timeline re-run the whole
  recommendation for departures every 2 hours over the next 48 hours. The safest
  window is marked, and one click re-plans for that time.
- **Route cards.** Each card has a strip map of risk from start to finish, miles at each
  level, average risk, ETA, and for the pick, one line on why it beat each of
  the others.
- **Checkpoint log.** Every checkpoint with its arrival time, wind, rain and snow
  meters, and notes when the load rule raised the risk. Hovering a row highlights
  the checkpoint on the map; clicking it jumps the timeline to when the truck is there.
- **Layers.** Composite risk, or wind, rain or snow alone, with the same band edges as the rules.
- Works on phones (map on top, panels stacked), with keyboard support and reduced motion respected.

## Quick start

Needs Python 3.11+ and Node 20+.

```bash
# API
cd backend
pip install -r requirements.txt -r requirements-dev.txt
python manage.py runserver            # live data: OSRM + Open-Meteo + Photon
# or, fully offline with synthetic routes and weather:
PROVIDER_MODE=demo python manage.py runserver

# UI (second terminal) — proxies /api to :8000
cd frontend
npm install
npm run dev                            # http://localhost:5173
```

Single-server mode: `cd frontend && npm run build`, then start Django. It serves the
built app at `/` and the API at `/api/*`.

Tests: `cd backend && pytest` (48 tests: rule boundaries, load rules, ETA and
sampling, ownership of miles, ranking, the live providers against recorded
response shapes, and the API end to end in demo mode).

## How it works

```
origin, destination ──► Router (OSRM) ── up to 3 routes + per-segment durations
                               │
                  build_track: cumulative miles + seconds (× truck factor)
                               │
          place_checkpoints: mile 0, every N mi, destination
                               │
      Open-Meteo hourly series for every checkpoint (one batched fetch)
                               │
   sample at departure + ETA ─► assess (wind/rain/snow + load rules) ─► level
                               │
     summarize (miles per level, avg risk) ─► rank ─► recommendation
                               └─► departure scan (same forecasts, +0…48 h)
```

### Routes
OSRM's public server gives the fastest route plus alternatives. It often returns
fewer than three on long trips, so Stormlane asks for extra routes through a via
point pushed sideways from the midpoint (±18%, then ±32% of the trip length).
It keeps a detour only if it shares less than 80% of its path with the routes it
already has and is at most 60% slower than the fastest. Routes are named after their two longest roads.

### ETAs
OSRM gives a duration for every segment of the geometry, so ETAs follow real road
speeds (slow in cities, fast on interstates) rather than an average. Those
durations come from a car profile, so they're multiplied by `TRUCK_SPEED_FACTOR`
(default 1.12). ETA at any mile is interpolated along the cumulative time array.

### Checkpoints and miles
Checkpoints sit at mile 0, every 10, 25 or 50 miles, and at the destination. Each
checkpoint **owns** the miles closer to it than to its neighbours (half of each
adjacent gap). That way owned miles add up to the route length exactly and no mile is
counted twice. "Severe miles" is the sum of the owned miles of Severe checkpoints.

### Weather at the arrival time
Each checkpoint is sampled at `departure + ETA`, not at departure:
- **Wind** (`wind_speed_10m`, sustained, mph) is interpolated linearly between hourly values.
- **Rain and snow** are Open-Meteo's preceding-hour totals, which are in/hr rates.
  The truck at 14:20 is in the hour ending 15:00, so that's the value used.
  Rain is `rain + showers`. Units are converted from mm and cm.
- Arrivals past the forecast horizon (about 16 days) count as *unknown miles*.
  They're shown, not guessed.

### Risk rules (exactly as specified)
| | Low | Moderate | High | Severe | No Travel |
|---|---|---|---|---|---|
| Wind (mph) | < 25 | 25 to < 35 | 35 to < 45 | 45 to < 55 | ≥ 55 |
| Rain (in/hr) | < 0.10 | 0.10 to < 0.25 | 0.25 to < 0.50 | 0.50 to 1.00 | > 1.00 |
| Snow (in/hr) | < 0.5 | 0.5 to < 1.0 | 1.0 to < 2.0 | 2.0 to 3.0 | > 3.0 |

The brief's ranges share endpoints. A shared endpoint goes to the **higher** band
(0.25 in/hr is High), except at the top, where the brief says No Travel is
strictly above 1.00 or 3.0. Load rules apply to wind: ≥ 55 mph is No Travel for
any load; 45–54 mph with **more than** 30,000 lb is No Travel; 35–44 mph with **more
than** 40,000 lb is Severe. A checkpoint's level is the worst of the three
factors, and the UI says which factor set it and whether the load rule raised it.
Encoded in `backend/planner/services/risk.py`; every boundary is tested.

### Recommendation
Routes are sorted by, in order:
1. No Travel miles (implicit in the brief: a No Travel mile is worse than a Severe one)
2. Severe miles
3. High miles
4. Average risk, weighted by distance (Low 0, Moderate 1, High 2, Severe 3, No Travel 4)
5. Travel time

Miles are compared to 0.1 mi and average risk to 0.01, so floating-point noise
can't decide the pick. The response explains the deciding criterion against
each other route (for example "15.8 fewer High miles than Route A"). If even the
best route has Severe or No Travel weather, an advisory points to the departure scan.

### Departure scan and corridor field
The departure scan reuses the hourly series already fetched, so the extra
analysis costs no extra API calls. The corridor field (`/api/heatmap`) is
loaded after the routes so they appear quickly. A grid evenly spaced in Web
Mercator covers the routes. Only cells within the corridor get forecasts, and the
client gets each cell's distance to the nearest route so the field can fade out
at the edges. The browser blends hours, upsamples the values (not the
colours, so the bands follow real contours), draws 1-pixel isolines at band
edges, and runs ~2,200 wind particles. Measured cost is about 2.6 ms per frame.

## API

| Method | Path | Body / query | Returns |
|---|---|---|---|
| GET | `/api/health` | — | `{ok, demo}` |
| GET | `/api/geocode` | `?q=Denver` | `{results: [{label, lat, lon, detail}]}` |
| POST | `/api/plan` | `{origin:{lat,lon,label}, destination, departure (ISO 8601), load_lb, interval_mi: 10\|25\|50}` | routes with geometry, timing, checkpoints (weather, risk), summaries, `recommendation`, `departure_scan` |
| POST | `/api/heatmap` | `{lines: [[[lon,lat],…]…], departure, load_lb}` | grid bounds, cell distances, 49-hour layers |

Validation errors return `400 {error, fields}`. Upstream failures return `502 {error}`
with a readable message. The UI shows both next to the right field.

## Configuration

| Env var | Default | |
|---|---|---|
| `PROVIDER_MODE` | `live` | `demo` = offline synthetic routes and weather (labelled in the UI) |
| `OSRM_URL` | public demo server | point at a self-hosted OSRM (truck profile) for production volume |
| `OPEN_METEO_URL` | public API | commercial endpoint if needed |
| `PHOTON_URL`, `NOMINATIM_URL` | public | geocoding (Photon first, Nominatim fallback) |
| `TRUCK_SPEED_FACTOR` | `1.12` | multiplier on car-profile durations |
| `DJANGO_DEBUG`, `DJANGO_SECRET_KEY`, `DJANGO_ALLOWED_HOSTS`, `DJANGO_CSRF_TRUSTED_ORIGINS` | | standard |
| `VITE_API_BASE` (frontend build) | same origin | set when hosting UI and API separately |

## Deploy

`docker build -t stormlane . && docker run -p 8000:8000 stormlane`. This is one
container: Node builds the UI, and Django/gunicorn serves it plus the API, with
WhiteNoise serving assets with compression. `render.yaml` deploys it to Render as
a Blueprint; any Docker host works too (Fly, Railway, Cloud Run).

## Known limits and next steps

- OSRM's public profile is for cars: no truck height, weight or hazmat
  restrictions. The speed factor corrects timing only. Production should use a
  truck-aware router (self-hosted OSRM or Valhalla with a truck profile, or a commercial API).
- Hours-of-service breaks (30 min after 8 h, 10 h off after 11 h) aren't
  added to ETAs yet. The ETA pipeline is the place to add them.
- Risk uses sustained wind as the brief defines it. Gusts are fetched and shown, and
  could become an extra rule.
- The public OSRM, Photon and Open-Meteo servers have fair-use limits. Responses
  are cached for 15 minutes in memory; use Redis if running several instances.
