"""Trip planning orchestration: routes → checkpoints → weather → risk → recommendation."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timedelta, timezone

from django.conf import settings

from .geo import build_track
from .providers import get_router, get_weather, is_demo
from .providers.base import HOUR
from .recommend import explain, rank, summarize
from .risk import Risk
from .sampling import assess_checkpoints, place_checkpoints

ROUTE_IDS = "ABC"
SCAN_HOURS = 48
SCAN_STEP_H = 2


@dataclass
class TripRequest:
    origin: dict  # {"lat", "lon", "label"}
    destination: dict
    departure: datetime
    load_lb: float
    interval_mi: int


def _iso(epoch: float) -> str:
    return datetime.fromtimestamp(epoch, timezone.utc).isoformat().replace("+00:00", "Z")


def _route_name(roads: list[str], idx: int) -> str:
    return "via " + " / ".join(roads) if roads else f"Route {ROUTE_IDS[idx]}"


def plan_trip(req: TripRequest) -> dict:
    origin = (req.origin["lon"], req.origin["lat"])
    dest = (req.destination["lon"], req.destination["lat"])
    dep = req.departure.timestamp()
    factor = settings.STORMLANE["TRUCK_SPEED_FACTOR"]

    candidates = get_router().routes(origin, dest, want=3)
    tracks = [build_track(c.coords, c.segment_seconds, c.duration_s, factor) for c in candidates]
    checkpoints = [place_checkpoints(t, req.interval_mi) for t in tracks]

    # One weather fetch covers the trip itself and every departure the scan tries.
    longest = max(t.total_seconds for t in tracks)
    flat = [(cp.lat, cp.lon) for cps in checkpoints for cp in cps]
    series_flat = get_weather().fetch(flat, dep, dep + longest + SCAN_HOURS * HOUR)
    series, k = [], 0
    for cps in checkpoints:
        series.append(series_flat[k:k + len(cps)])
        k += len(cps)

    results = [assess_checkpoints(cps, s, dep, req.load_lb) for cps, s in zip(checkpoints, series)]
    summaries = [summarize(r, t.total_seconds, t.total_miles) for r, t in zip(results, tracks)]
    order = rank(summaries)
    best = order[0]
    names = [_route_name(c.roads, i) for i, c in enumerate(candidates)]

    routes = []
    for i, (cand, track, res, summ) in enumerate(zip(candidates, tracks, results, summaries)):
        geom = track.decimated(max(0.2, track.total_miles / 2500))
        routes.append({
            "id": ROUTE_IDS[i],
            "name": names[i],
            "roads": cand.roads,
            "source": cand.source,
            "rank": order.index(i) + 1,
            "recommended": i == best,
            "arrival": _iso(dep + track.total_seconds),
            "summary": summ.as_dict(),
            "geometry": {
                "coordinates": [[round(lon, 5), round(lat, 5)] for lon, lat in geom.coords],
                "miles": [round(m, 2) for m in geom.miles],
                "seconds": [round(s) for s in geom.seconds],
            },
            "checkpoints": [
                {
                    "index": r.checkpoint.index,
                    "mile": round(r.checkpoint.mile, 1),
                    "lon": round(r.checkpoint.lon, 5),
                    "lat": round(r.checkpoint.lat, 5),
                    "eta": _iso(dep + r.checkpoint.eta_s),
                    "eta_s": round(r.checkpoint.eta_s),
                    "owned_mi": round(r.checkpoint.owned_mi, 2),
                    "weather": r.weather,
                    "risk": r.assessment.as_dict() if r.assessment else None,
                }
                for r in res
            ],
        })

    reasons = [explain(summaries[best], summaries[j], f"Route {ROUTE_IDS[j]}") for j in order[1:]]
    worst = summaries[best].max_level
    advisory = None
    if worst is not None and worst >= Risk.SEVERE:
        advisory = ("Even the safest route crosses No Travel conditions — consider a later departure."
                    if worst == Risk.NO_TRAVEL else
                    "The safest route still has Severe weather on it — check the departure scan for a better window.")

    return {
        "demo": is_demo(),
        "request": {
            "origin": req.origin,
            "destination": req.destination,
            "departure": _iso(dep),
            "load_lb": req.load_lb,
            "interval_mi": req.interval_mi,
            "truck_speed_factor": factor,
        },
        "routes": routes,
        "recommendation": {"route_id": ROUTE_IDS[best], "reasons": reasons, "advisory": advisory},
        "departure_scan": _departure_scan(checkpoints, series, tracks, dep, req.load_lb),
    }


def _departure_scan(checkpoints, series, tracks, dep: float, load_lb: float) -> dict:
    """Re-run the recommendation for departures 0–48 h later using the same forecasts."""
    slots = []
    for offset_h in range(0, SCAN_HOURS + 1, SCAN_STEP_H):
        start = dep + offset_h * HOUR
        summ = [summarize(assess_checkpoints(cps, s, start, load_lb), t.total_seconds, t.total_miles)
                for cps, s, t in zip(checkpoints, series, tracks)]
        b = rank(summ)[0]
        s = summ[b]
        slots.append({
            "offset_h": offset_h,
            "departure": _iso(start),
            "best_route_id": ROUTE_IDS[b],
            "max_level": int(s.max_level) if s.max_level is not None else None,
            "avg_risk": round(s.avg_risk, 2),
            "no_travel_mi": round(s.miles_by_level[Risk.NO_TRAVEL], 1),
            "severe_mi": round(s.miles_by_level[Risk.SEVERE], 1),
            "high_mi": round(s.miles_by_level[Risk.HIGH], 1),
            "unknown_mi": round(s.unknown_mi, 1),
            "_key": s.key(),
        })
    best = min(slots, key=lambda x: (x["_key"], x["offset_h"]))
    for s in slots:
        del s["_key"]
    return {"step_h": SCAN_STEP_H, "slots": slots, "safest_offset_h": best["offset_h"]}


def validate_departure(dep: datetime) -> str | None:
    now = datetime.now(timezone.utc)
    if dep < now - timedelta(hours=1):
        return "Departure is in the past. Pick a time from now onward."
    if dep > now + timedelta(days=13):
        return "Forecasts only reach about two weeks out. Pick a departure within 13 days."
    return None

