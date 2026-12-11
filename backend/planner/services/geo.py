"""Small geometry helpers. Coordinates are (lon, lat) tuples, as in GeoJSON."""

from __future__ import annotations

import math
from bisect import bisect_right
from dataclasses import dataclass

EARTH_RADIUS_MI = 3958.7613
METERS_PER_MILE = 1609.344

LonLat = tuple[float, float]


def haversine_mi(a: LonLat, b: LonLat) -> float:
    lon1, lat1 = map(math.radians, a)
    lon2, lat2 = map(math.radians, b)
    dlat = lat2 - lat1
    dlon = lon2 - lon1
    h = math.sin(dlat / 2) ** 2 + math.cos(lat1) * math.cos(lat2) * math.sin(dlon / 2) ** 2
    return 2 * EARTH_RADIUS_MI * math.asin(min(1.0, math.sqrt(h)))


def cumulative_miles(coords: list[LonLat]) -> list[float]:
    out = [0.0]
    for i in range(1, len(coords)):
        out.append(out[-1] + haversine_mi(coords[i - 1], coords[i]))
    return out


def interpolate_at(values: list[float], positions: list[float], target: float) -> tuple[int, float]:
    """Return (segment index i, fraction f) such that target lies between
    positions[i] and positions[i+1]. `positions` must be non-decreasing."""
    if target <= positions[0]:
        return 0, 0.0
    if target >= positions[-1]:
        return len(positions) - 2, 1.0
    i = bisect_right(positions, target) - 1
    span = positions[i + 1] - positions[i]
    f = 0.0 if span <= 0 else (target - positions[i]) / span
    return i, f


def lerp(a: float, b: float, f: float) -> float:
    return a + (b - a) * f


def lerp_point(a: LonLat, b: LonLat, f: float) -> LonLat:
    return (lerp(a[0], b[0], f), lerp(a[1], b[1], f))


@dataclass
class Track:
    """A route polyline with cumulative distance (mi) and elapsed time (s)."""

    coords: list[LonLat]
    miles: list[float]
    seconds: list[float]

    @property
    def total_miles(self) -> float:
        return self.miles[-1]

    @property
    def total_seconds(self) -> float:
        return self.seconds[-1]

    def at_mile(self, mile: float) -> tuple[LonLat, float]:
        i, f = interpolate_at([], self.miles, mile)
        return (
            lerp_point(self.coords[i], self.coords[i + 1], f),
            lerp(self.seconds[i], self.seconds[i + 1], f),
        )

    def decimated(self, min_spacing_mi: float) -> "Track":
        """Drop vertices closer than `min_spacing_mi` (keeps first and last)."""
        keep = [0]
        for i in range(1, len(self.coords) - 1):
            if self.miles[i] - self.miles[keep[-1]] >= min_spacing_mi:
                keep.append(i)
        keep.append(len(self.coords) - 1)
        return Track(
            coords=[self.coords[i] for i in keep],
            miles=[self.miles[i] for i in keep],
            seconds=[self.seconds[i] for i in keep],
        )


def build_track(coords: list[LonLat], segment_seconds: list[float] | None, total_seconds: float,
                time_factor: float = 1.0) -> Track:
    """Combine geometry with per-segment durations into a Track.

    If the routing API's per-segment durations are missing or misaligned we
    spread `total_seconds` over the route in proportion to distance.
    """
    miles = cumulative_miles(coords)
    n_seg = len(coords) - 1
    if segment_seconds and len(segment_seconds) == n_seg and sum(segment_seconds) > 0:
        seg = list(segment_seconds)
    else:
        total_mi = miles[-1] or 1.0
        seg = [(miles[i + 1] - miles[i]) / total_mi * total_seconds for i in range(n_seg)]
    seconds = [0.0]
    for s in seg:
        seconds.append(seconds[-1] + max(0.0, s) * time_factor)
    return Track(coords=coords, miles=miles, seconds=seconds)


# --- Web Mercator (heatmap grid rows are spaced evenly in Mercator y) ---------

def lat_to_merc_y(lat: float) -> float:
    lat = max(min(lat, 85.0), -85.0)
    return math.log(math.tan(math.pi / 4 + math.radians(lat) / 2))


def merc_y_to_lat(y: float) -> float:
    return math.degrees(2 * math.atan(math.exp(y)) - math.pi / 2)
