"""Route summaries and the recommendation ordering.

Ordering, per the brief (lower is better at each step, ties fall through):
    0. No Travel miles   (implied: a No Travel mile is worse than a Severe one)
    1. Severe miles
    2. High miles
    3. Average risk      (distance-weighted, Low=0 … No Travel=4)
    4. Travel time

Miles are compared at 0.1 mi and average risk at 0.01 so float noise from
different geometries can't decide a recommendation.
"""

from __future__ import annotations

from dataclasses import dataclass, field

from .risk import Risk
from .sampling import CheckpointResult

LEVELS = list(Risk)


@dataclass
class RouteSummary:
    miles_by_level: dict[Risk, float]
    unknown_mi: float
    avg_risk: float
    max_level: Risk | None
    duration_s: float
    distance_mi: float
    drivers: dict[str, float] = field(default_factory=dict)  # miles where each factor sets the level

    def key(self) -> tuple:
        m = self.miles_by_level
        return (
            round(m[Risk.NO_TRAVEL], 1),
            round(m[Risk.SEVERE], 1),
            round(m[Risk.HIGH], 1),
            round(self.avg_risk, 2),
            round(self.duration_s),
        )

    def as_dict(self) -> dict:
        return {
            "miles_by_level": {lvl.key: round(self.miles_by_level[lvl], 1) for lvl in LEVELS},
            "unknown_mi": round(self.unknown_mi, 1),
            "avg_risk": round(self.avg_risk, 2),
            "max_level": int(self.max_level) if self.max_level is not None else None,
            "duration_s": round(self.duration_s),
            "distance_mi": round(self.distance_mi, 1),
            "drivers": {k: round(v, 1) for k, v in self.drivers.items()},
        }


def summarize(results: list[CheckpointResult], duration_s: float, distance_mi: float) -> RouteSummary:
    miles = {lvl: 0.0 for lvl in LEVELS}
    drivers = {"wind": 0.0, "rain": 0.0, "snow": 0.0}
    unknown = 0.0
    weighted = 0.0
    max_level: Risk | None = None
    for r in results:
        owned = r.checkpoint.owned_mi
        if r.assessment is None:
            unknown += owned
            continue
        lvl = r.assessment.level
        miles[lvl] += owned
        weighted += int(lvl) * owned
        for d in r.assessment.drivers:
            drivers[d] += owned
        max_level = lvl if max_level is None else max(max_level, lvl)
    known = distance_mi - unknown
    return RouteSummary(
        miles_by_level=miles,
        unknown_mi=unknown,
        avg_risk=weighted / known if known > 0 else 0.0,
        max_level=max_level,
        duration_s=duration_s,
        distance_mi=distance_mi,
        drivers=drivers,
    )


def rank(summaries: list[RouteSummary]) -> list[int]:
    """Indices of `summaries`, best first."""
    return sorted(range(len(summaries)), key=lambda i: summaries[i].key())


def _fmt_minutes(seconds: float) -> str:
    m = round(abs(seconds) / 60)
    return f"{m // 60} h {m % 60:02d} min" if m >= 60 else f"{m} min"


CRITERIA = (
    ("No Travel miles", 0),
    ("Severe miles", 1),
    ("High miles", 2),
    ("average risk", 3),
    ("travel time", 4),
)


def explain(best: RouteSummary, other: RouteSummary, other_name: str) -> str:
    """One sentence on the deciding criterion between the pick and another route."""
    a, b = best.key(), other.key()
    for label, idx in CRITERIA:
        if a[idx] == b[idx]:
            continue
        diff = b[idx] - a[idx]
        if idx <= 2:
            return f"{diff:.1f} fewer {label} than {other_name}"
        if idx == 3:
            return f"lower average risk than {other_name} ({a[idx]:.2f} vs {b[idx]:.2f}) with equal High+ miles"
        return f"same weather exposure as {other_name}, {_fmt_minutes(diff)} faster"
    return f"identical to {other_name} on every criterion"
