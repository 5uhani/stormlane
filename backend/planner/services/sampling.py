"""Checkpoint placement along a route and per-checkpoint weather assessment."""

from __future__ import annotations

from dataclasses import dataclass

from .geo import Track
from .providers.base import HourlySeries
from .risk import Assessment, assess

ALLOWED_INTERVALS = (10, 25, 50)
MIN_TAIL_MI = 0.5  # don't add a destination checkpoint this close to the last one


@dataclass
class Checkpoint:
    index: int
    mile: float
    lon: float
    lat: float
    eta_s: float  # seconds after departure the truck reaches this point
    owned_mi: float  # route miles this checkpoint's weather stands for


def place_checkpoints(track: Track, interval_mi: float) -> list[Checkpoint]:
    """Checkpoints at mile 0, every `interval_mi`, and at the destination.

    Each checkpoint "owns" the route miles closer to it than to its
    neighbours (half the gap on each side), so owned miles add up to the
    route length exactly and risk miles are never double-counted.
    """
    total = track.total_miles
    miles: list[float] = []
    m = 0.0
    while m < total:
        miles.append(m)
        m += interval_mi
    if not miles or total - miles[-1] > MIN_TAIL_MI:
        miles.append(total)
    else:
        miles[-1] = total  # snap a sliver-close last checkpoint onto the destination

    cps: list[Checkpoint] = []
    for i, mile in enumerate(miles):
        (lon, lat), secs = track.at_mile(mile)
        left = (mile - miles[i - 1]) / 2 if i > 0 else 0.0
        right = (miles[i + 1] - mile) / 2 if i < len(miles) - 1 else 0.0
        cps.append(Checkpoint(i, mile, lon, lat, secs, left + right))
    return cps


@dataclass
class CheckpointResult:
    checkpoint: Checkpoint
    weather: dict | None  # None when the ETA falls outside the forecast
    assessment: Assessment | None


def assess_checkpoints(cps: list[Checkpoint], series: list[HourlySeries | None],
                       departure_epoch: float, load_lb: float) -> list[CheckpointResult]:
    out = []
    for cp, s in zip(cps, series):
        w = s.sample(departure_epoch + cp.eta_s) if s is not None else None
        a = assess(w["wind_mph"], w["rain_in"], w["snow_in"], load_lb) if w else None
        out.append(CheckpointResult(cp, w, a))
    return out
