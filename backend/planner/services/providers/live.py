"""Live providers: OSRM (routing), Open-Meteo (weather), Photon/Nominatim (geocoding).

All three are free and keyless. Base URLs are configurable so a self-hosted
OSRM or a commercial Open-Meteo plan can be dropped in.
"""

from __future__ import annotations

import hashlib
import json
import logging
import math
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone

import requests
from django.conf import settings
from django.core.cache import cache
from requests.adapters import HTTPAdapter
from urllib3.util.retry import Retry

from ..geo import LonLat, haversine_mi
from .base import HourlySeries, Place, ProviderError, RouteCandidate

log = logging.getLogger(__name__)

MM_PER_IN = 25.4
CM_PER_IN = 2.54
OPEN_METEO_MAX_DAYS = 16
WEATHER_CHUNK = 50  # locations per Open-Meteo request


def _conf(key: str):
    return settings.STORMLANE[key]


_session: requests.Session | None = None


def session() -> requests.Session:
    global _session
    if _session is None:
        s = requests.Session()
        retry = Retry(total=3, backoff_factor=0.6, status_forcelist=(429, 500, 502, 503, 504),
                      allowed_methods=("GET",))
        s.mount("https://", HTTPAdapter(max_retries=retry, pool_maxsize=8))
        s.mount("http://", HTTPAdapter(max_retries=retry, pool_maxsize=8))
        s.headers["User-Agent"] = _conf("USER_AGENT")
        _session = s
    return _session


def _get_json(url: str, params: dict, what: str):
    key = "http:" + hashlib.sha1((url + json.dumps(params, sort_keys=True)).encode()).hexdigest()
    hit = cache.get(key)
    if hit is not None:
        return hit
    try:
        r = session().get(url, params=params, timeout=_conf("HTTP_TIMEOUT"))
    except requests.RequestException as exc:
        raise ProviderError(f"{what} service is unreachable ({exc.__class__.__name__}).") from exc
    if r.status_code >= 400:
        detail = r.text[:200]
        raise ProviderError(f"{what} service returned HTTP {r.status_code}: {detail}")
    data = r.json()
    cache.set(key, data)
    return data


# --- Geocoding ------------------------------------------------------------------

class LiveGeocoder:
    def search(self, query: str, limit: int = 6) -> list[Place]:
        try:
            return self._photon(query, limit)
        except ProviderError as exc:
            log.warning("Photon failed, falling back to Nominatim: %s", exc)
            return self._nominatim(query, limit)

    def _photon(self, query: str, limit: int) -> list[Place]:
        data = _get_json(_conf("PHOTON_URL"), {"q": query, "limit": limit, "lang": "en"}, "Geocoding")
        places = []
        for f in data.get("features", []):
            p = f.get("properties", {})
            lon, lat = f["geometry"]["coordinates"]
            name = p.get("name") or p.get("city") or p.get("street") or query
            detail = ", ".join(x for x in (p.get("city") if p.get("city") != name else None,
                                           p.get("state"), p.get("country")) if x)
            places.append(Place(label=name, lat=lat, lon=lon, detail=detail))
        return places

    def _nominatim(self, query: str, limit: int) -> list[Place]:
        data = _get_json(_conf("NOMINATIM_URL"),
                         {"q": query, "format": "jsonv2", "limit": limit}, "Geocoding")
        out = []
        for d in data:
            parts = d.get("display_name", "").split(", ")
            out.append(Place(label=parts[0], lat=float(d["lat"]), lon=float(d["lon"]),
                             detail=", ".join(parts[1:4])))
        return out


# --- Routing --------------------------------------------------------------------

def _overlap(a: list[LonLat], b: list[LonLat]) -> float:
    """Share of the shorter route's ~1 km cells that the other route also visits."""
    def cells(cs):
        return {(round(lon * 100), round(lat * 100)) for lon, lat in cs}
    ca, cb = cells(a), cells(b)
    return len(ca & cb) / max(1, min(len(ca), len(cb)))


def _major_roads(legs: list[dict], top: int = 2) -> list[str]:
    by_road: dict[str, float] = defaultdict(float)
    for leg in legs:
        for step in leg.get("steps", []):
            name = step.get("ref") or step.get("name")
            if name:
                by_road[name.split(";")[0].strip()] += step.get("distance", 0.0)
    ranked = sorted(by_road.items(), key=lambda kv: -kv[1])
    return [name for name, _ in ranked[:top]]


class LiveRouter:
    def __init__(self):
        self.base = _conf("OSRM_URL").rstrip("/")

    def _request(self, points: list[LonLat], alternatives: bool) -> list[RouteCandidate]:
        path = ";".join(f"{lon:.5f},{lat:.5f}" for lon, lat in points)
        params = {
            "alternatives": "3" if alternatives else "false",
            "overview": "full",
            "geometries": "geojson",
            "annotations": "duration",
            "steps": "true",
        }
        data = _get_json(f"{self.base}/route/v1/driving/{path}", params, "Routing")
        if data.get("code") != "Ok":
            raise ProviderError(f"Routing failed: {data.get('message') or data.get('code')}")
        out = []
        for r in data["routes"]:
            seg: list[float] = []
            for leg in r["legs"]:
                seg.extend(leg.get("annotation", {}).get("duration", []))
            out.append(RouteCandidate(
                coords=[tuple(c) for c in r["geometry"]["coordinates"]],
                distance_m=r["distance"],
                duration_s=r["duration"],
                segment_seconds=seg or None,
                roads=_major_roads(r["legs"]),
            ))
        return out

    def routes(self, origin: LonLat, destination: LonLat, want: int = 3) -> list[RouteCandidate]:
        found = self._request([origin, destination], alternatives=True)
        if not found:
            raise ProviderError("No drivable route found between these places.")
        fastest = found[0].duration_s

        # OSRM often returns fewer than 3 alternatives on long trips. Force
        # distinct corridors by routing through a via-point pushed sideways from
        # the midpoint, keeping only results that are genuinely different and
        # not absurdly slower.
        if len(found) < want:
            straight_mi = haversine_mi(origin, destination)
            mid = ((origin[0] + destination[0]) / 2, (origin[1] + destination[1]) / 2)
            dx, dy = destination[0] - origin[0], destination[1] - origin[1]
            norm = math.hypot(dx, dy) or 1.0
            px, py = -dy / norm, dx / norm  # unit perpendicular, in degrees
            deg = straight_mi / 69.0
            for k in (0.18, -0.18, 0.32, -0.32):
                if len(found) >= want:
                    break
                via = (mid[0] + px * deg * k / math.cos(math.radians(mid[1])), mid[1] + py * deg * k)
                try:
                    cand = self._request([origin, via, destination], alternatives=False)[0]
                except ProviderError as exc:
                    log.info("Detour via %s failed: %s", via, exc)
                    continue
                if cand.duration_s > fastest * 1.6:
                    continue
                if all(_overlap(cand.coords, f.coords) < 0.8 for f in found):
                    cand.source = "osrm-via"
                    found.append(cand)
        return found[:want]


# --- Weather --------------------------------------------------------------------

class LiveWeather:
    HOURLY = "wind_speed_10m,wind_gusts_10m,wind_direction_10m,rain,showers,snowfall"

    def fetch(self, points: list[tuple[float, float]], start: float, end: float) -> list[HourlySeries | None]:
        """Hourly series for each (lat, lon) covering [start, end] epoch seconds."""
        if not points:
            return []
        today = datetime.now(timezone.utc).date()
        d0 = max(datetime.fromtimestamp(start, timezone.utc).date(), today - timedelta(days=1))
        d1 = min(datetime.fromtimestamp(end, timezone.utc).date(), today + timedelta(days=OPEN_METEO_MAX_DAYS - 1))
        if d1 < d0:
            return [None] * len(points)

        # De-duplicate near-identical points (~1 km) to save API calls.
        keys = [(round(lat, 2), round(lon, 2)) for lat, lon in points]
        unique = list(dict.fromkeys(keys))
        chunks = [unique[i:i + WEATHER_CHUNK] for i in range(0, len(unique), WEATHER_CHUNK)]

        def run(chunk):
            params = {
                "latitude": ",".join(f"{lat:.2f}" for lat, _ in chunk),
                "longitude": ",".join(f"{lon:.2f}" for _, lon in chunk),
                "hourly": self.HOURLY,
                "wind_speed_unit": "mph",
                "timezone": "GMT",
                "timeformat": "unixtime",
                "start_date": d0.isoformat(),
                "end_date": d1.isoformat(),
            }
            data = _get_json(_conf("OPEN_METEO_URL"), params, "Weather")
            items = data if isinstance(data, list) else [data]
            return [self._parse(it) for it in items]

        with ThreadPoolExecutor(max_workers=4) as pool:
            results = list(pool.map(run, chunks))
        by_key = {k: s for chunk, res in zip(chunks, results) for k, s in zip(chunk, res)}
        return [by_key.get(k) for k in keys]

    @staticmethod
    def _parse(item: dict) -> HourlySeries:
        h = item["hourly"]

        def col(name: str, scale: float = 1.0) -> list[float]:
            return [(v or 0.0) / scale for v in h.get(name, [])]

        rain = [a + b for a, b in zip(col("rain", MM_PER_IN), col("showers", MM_PER_IN))]
        return HourlySeries(
            t0=int(h["time"][0]),
            wind_mph=col("wind_speed_10m"),
            gust_mph=col("wind_gusts_10m"),
            wind_dir=col("wind_direction_10m"),
            rain_in=rain,
            snow_in=col("snowfall", CM_PER_IN),
        )

