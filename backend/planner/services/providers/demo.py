"""Deterministic offline providers (PROVIDER_MODE=demo).

They let the whole app run without network access: tests, screenshots, and
a fallback for walkthroughs. Routes are smooth arcs between the two points;
weather is a synthetic field of storm cells drifting east across the map.
Nothing here is a forecast, and the UI labels demo results as such.
"""

from __future__ import annotations

import math

from ..geo import LonLat, cumulative_miles, haversine_mi
from .base import HOUR, HourlySeries, Place, ProviderError, RouteCandidate

CITIES = [
    ("Albuquerque", "NM", 35.0844, -106.6504), ("Amarillo", "TX", 35.2220, -101.8313),
    ("Atlanta", "GA", 33.7490, -84.3880), ("Austin", "TX", 30.2672, -97.7431),
    ("Billings", "MT", 45.7833, -108.5007), ("Boise", "ID", 43.6150, -116.2023),
    ("Boston", "MA", 42.3601, -71.0589), ("Charlotte", "NC", 35.2271, -80.8431),
    ("Cheyenne", "WY", 41.1400, -104.8202), ("Chicago", "IL", 41.8781, -87.6298),
    ("Columbus", "OH", 39.9612, -82.9988), ("Dallas", "TX", 32.7767, -96.7970),
    ("Denver", "CO", 39.7392, -104.9903), ("Des Moines", "IA", 41.5868, -93.6250),
    ("Detroit", "MI", 42.3314, -83.0458), ("El Paso", "TX", 31.7619, -106.4850),
    ("Fargo", "ND", 46.8772, -96.7898), ("Houston", "TX", 29.7604, -95.3698),
    ("Indianapolis", "IN", 39.7684, -86.1581), ("Jacksonville", "FL", 30.3322, -81.6557),
    ("Kansas City", "MO", 39.0997, -94.5786), ("Las Vegas", "NV", 36.1699, -115.1398),
    ("Little Rock", "AR", 34.7465, -92.2896), ("Los Angeles", "CA", 34.0522, -118.2437),
    ("Louisville", "KY", 38.2527, -85.7585), ("Memphis", "TN", 35.1495, -90.0490),
    ("Miami", "FL", 25.7617, -80.1918), ("Minneapolis", "MN", 44.9778, -93.2650),
    ("Nashville", "TN", 36.1627, -86.7816), ("New Orleans", "LA", 29.9511, -90.0715),
    ("New York", "NY", 40.7128, -74.0060), ("Oklahoma City", "OK", 35.4676, -97.5164),
    ("Omaha", "NE", 41.2565, -95.9345), ("Philadelphia", "PA", 39.9526, -75.1652),
    ("Phoenix", "AZ", 33.4484, -112.0740), ("Pittsburgh", "PA", 40.4406, -79.9959),
    ("Portland", "OR", 45.5152, -122.6784), ("Reno", "NV", 39.5296, -119.8138),
    ("Sacramento", "CA", 38.5816, -121.4944), ("Salt Lake City", "UT", 40.7608, -111.8910),
    ("San Antonio", "TX", 29.4241, -98.4936), ("San Francisco", "CA", 37.7749, -122.4194),
    ("Seattle", "WA", 47.6062, -122.3321), ("St. Louis", "MO", 38.6270, -90.1994),
    ("Tulsa", "OK", 36.1540, -95.9928), ("Wichita", "KS", 37.6872, -97.3301),
]


class DemoGeocoder:
    def search(self, query: str, limit: int = 6) -> list[Place]:
        q = query.strip().lower()
        if not q:
            return []
        ranked = sorted(
            (c for c in CITIES if q in f"{c[0]}, {c[1]}".lower()),
            key=lambda c: (not c[0].lower().startswith(q), c[0]),
        )
        return [Place(label=n, lat=lat, lon=lon, detail=f"{st}, United States")
                for n, st, lat, lon in ranked[:limit]]


class DemoRouter:
    # (perpendicular bend as share of trip length, label)
    VARIANTS = ((0.035, "Direct corridor"), (0.20, "Left-hand arc"), (-0.17, "Right-hand arc"))

    def routes(self, origin: LonLat, destination: LonLat, want: int = 3) -> list[RouteCandidate]:
        straight = haversine_mi(origin, destination)
        if straight < 5:
            raise ProviderError("Origin and destination are too close together to plan a route.")
        out = []
        for bend, label in self.VARIANTS[:want]:
            coords = self._arc(origin, destination, bend)
            miles = cumulative_miles(coords)
            seg = []
            for i in range(len(coords) - 1):
                d = miles[i + 1] - miles[i]
                near_city = miles[i] < 12 or miles[-1] - miles[i] < 12
                mph = 38 if near_city else 62 + 4 * math.sin(miles[i] / 37)
                seg.append(d / mph * HOUR)
            out.append(RouteCandidate(coords=coords, distance_m=miles[-1] * 1609.344,
                                      duration_s=sum(seg), segment_seconds=seg,
                                      roads=[label], source="demo"))
        return out

    @staticmethod
    def _arc(a: LonLat, b: LonLat, bend: float) -> list[LonLat]:
        coslat = math.cos(math.radians((a[1] + b[1]) / 2))
        ax, ay, bx, by = a[0] * coslat, a[1], b[0] * coslat, b[1]
        dx, dy = bx - ax, by - ay
        length = math.hypot(dx, dy)
        cx = (ax + bx) / 2 - dy * bend * 2
        cy = (ay + by) / 2 + dx * bend * 2
        n = max(40, int(haversine_mi(a, b) * 1.5))
        pts = []
        for i in range(n + 1):
            t = i / n
            x = (1 - t) ** 2 * ax + 2 * (1 - t) * t * cx + t * t * bx
            y = (1 - t) ** 2 * ay + 2 * (1 - t) * t * cy + t * t * by
            # Gentle road-like wobble that vanishes at the endpoints.
            w = math.sin(t * math.pi) * 0.012 * length * math.sin(t * 23 + bend * 40)
            x += -dy / (length or 1) * w
            y += dx / (length or 1) * w
            pts.append((round(x / coslat, 5), round(y, 5)))
        return pts


# --- Synthetic weather field ---------------------------------------------------

STORMS = [  # (lon at t=0, lat, radius deg, peak intensity, drift deg/h, phase)
    (-118.0, 44.0, 2.6, 1.05, 0.30, 0.0),
    (-108.0, 36.5, 2.2, 0.85, 0.36, 1.3),
    (-101.0, 41.5, 3.0, 1.15, 0.33, 2.1),
    (-96.0, 33.5, 2.4, 1.00, 0.40, 3.7),
    (-90.0, 38.5, 2.8, 0.80, 0.34, 4.4),
    (-84.0, 31.0, 2.0, 0.90, 0.38, 5.2),
    (-79.0, 42.0, 2.5, 0.95, 0.31, 0.7),
    (-124.0, 37.0, 2.3, 0.75, 0.35, 2.9),
]
WRAP_W, WRAP_E = -130.0, -62.0


def demo_weather_at(lon: float, lat: float, t: float) -> dict:
    th = t / HOUR
    wind_u, wind_v = 6.0, 2.5  # westerly background flow (mph components, toward E/N)
    wind_u += 4 * math.sin(lat / 3 + th / 9)
    liquid = 0.0
    for lon0, lat0, radius, peak, drift, phase in STORMS:
        span = WRAP_E - WRAP_W
        cx = WRAP_W + ((lon0 - WRAP_W + drift * th) % span)
        cy = lat0 + 1.8 * math.sin(th / 14 + phase)
        strength = peak * (0.55 + 0.45 * math.sin(th / 10 + phase * 1.7))
        dx = (lon - cx) * math.cos(math.radians(lat))
        dy = lat - cy
        r2 = (dx * dx + dy * dy) / (radius * radius)
        g = math.exp(-r2)
        if g < 1e-4:
            continue
        # Cyclonic (counter-clockwise) rotation that peaks on the cell's flank.
        swirl = 58 * strength * math.sqrt(r2) * math.exp(-r2 + 0.5)
        dist = math.sqrt(dx * dx + dy * dy) or 1.0
        wind_u += -dy / dist * swirl
        wind_v += dx / dist * swirl
        liquid += 1.25 * strength * g ** 1.6
    speed = math.hypot(wind_u, wind_v)
    from_dir = (math.degrees(math.atan2(-wind_u, -wind_v)) + 360) % 360
    snow_share = min(1.0, max(0.0, (lat - 38.5) / 4.0))
    return {
        "wind_mph": speed,
        "gust_mph": speed * 1.35 + 3,
        "wind_dir": from_dir,
        "rain_in": liquid * (1 - snow_share),
        # ~10:1 snow-to-liquid ratio, scaled down so snow bands stay plausible.
        "snow_in": liquid * snow_share * 3.2,
    }


class DemoWeather:
    def fetch(self, points: list[tuple[float, float]], start: float, end: float) -> list[HourlySeries]:
        t0 = int(start // HOUR * HOUR)
        n = int(math.ceil((end - t0) / HOUR)) + 2
        out = []
        for lat, lon in points:
            rows = [demo_weather_at(lon, lat, t0 + k * HOUR) for k in range(n)]
            out.append(HourlySeries(
                t0=t0,
                wind_mph=[r["wind_mph"] for r in rows],
                gust_mph=[r["gust_mph"] for r in rows],
                wind_dir=[r["wind_dir"] for r in rows],
                rain_in=[r["rain_in"] for r in rows],
                snow_in=[r["snow_in"] for r in rows],
            ))
        return out
