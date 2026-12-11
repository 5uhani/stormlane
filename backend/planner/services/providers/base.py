"""Provider-neutral data types. Live and demo providers both return these."""

from __future__ import annotations

import math
from dataclasses import dataclass, field

from ..geo import LonLat

HOUR = 3600


class ProviderError(RuntimeError):
    """An upstream API failed in a way the user should hear about."""


@dataclass
class Place:
    label: str
    lat: float
    lon: float
    detail: str = ""

    def as_dict(self) -> dict:
        return {"label": self.label, "lat": self.lat, "lon": self.lon, "detail": self.detail}


@dataclass
class RouteCandidate:
    coords: list[LonLat]
    distance_m: float
    duration_s: float
    segment_seconds: list[float] | None
    roads: list[str] = field(default_factory=list)  # major roads, longest first
    source: str = "osrm"


@dataclass
class HourlySeries:
    """Hourly weather for one location. Index k covers the hour ending at
    t0 + k*3600 for accumulations (rain/snow) and is an instant for wind."""

    t0: int  # epoch seconds of index 0 (top of an hour, UTC)
    wind_mph: list[float]
    gust_mph: list[float]
    wind_dir: list[float]  # degrees, direction the wind blows FROM
    rain_in: list[float]  # liquid precipitation in the preceding hour (in)
    snow_in: list[float]  # snowfall in the preceding hour (in)

    def __len__(self) -> int:
        return len(self.wind_mph)

    def sample(self, t: float) -> dict | None:
        """Weather at epoch time t, or None if t is outside the forecast.

        Wind is linearly interpolated between hourly instants. Rain and snow
        are preceding-hour totals (i.e. in/hr rates), so the hour that
        *contains* t is the value stamped at the next whole hour.
        """
        f = (t - self.t0) / HOUR
        if f < -1e-6 or f > len(self) - 1 + 1e-6:
            return None
        f = min(max(f, 0.0), len(self) - 1.0)  # absorb float rounding at the ends
        lo = int(math.floor(f))
        hi = min(lo + 1, len(self) - 1)
        frac = f - lo
        bucket = int(math.ceil(f)) if f > lo else lo

        def interp(arr: list[float]) -> float:
            return arr[lo] + (arr[hi] - arr[lo]) * frac

        # Interpolate direction through its shortest arc.
        d0, d1 = self.wind_dir[lo], self.wind_dir[hi]
        delta = ((d1 - d0 + 540) % 360) - 180
        return {
            "wind_mph": round(interp(self.wind_mph), 1),
            "gust_mph": round(interp(self.gust_mph), 1),
            "wind_dir": round((d0 + delta * frac) % 360),
            "rain_in": round(self.rain_in[bucket], 3),
            "snow_in": round(self.snow_in[bucket], 3),
        }
