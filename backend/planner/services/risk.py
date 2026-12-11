"""Weather risk classification — a direct encoding of the assessment's rule table.

Boundary handling (the table's ranges share endpoints, so we pick one reading
and apply it consistently):

    Wind (mph)    Low <25 | Moderate 25–<35 | High 35–<45 | Severe 45–<55 | No Travel ≥55
    Rain (in/hr)  Low <0.10 | Moderate 0.10–<0.25 | High 0.25–<0.50 | Severe 0.50–1.00 | No Travel >1.00
    Snow (in/hr)  Low <0.5  | Moderate 0.5–<1.0   | High 1.0–<2.0   | Severe 2.0–3.0   | No Travel >3.0

A shared endpoint (e.g. 0.25 in/hr) belongs to the *higher* band, except at the
top where the table says "No Travel" is strictly greater than 1.00 / 3.0.

Load rules escalate wind risk for heavy trucks:
    ≥55 mph                  → No Travel for any load
    45–54 mph and >30,000 lb → No Travel
    35–44 mph and >40,000 lb → Severe

A checkpoint's level is the worst of wind (after load rules), rain and snow.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from enum import IntEnum


class Risk(IntEnum):
    LOW = 0
    MODERATE = 1
    HIGH = 2
    SEVERE = 3
    NO_TRAVEL = 4

    @property
    def label(self) -> str:
        return RISK_LABELS[self]

    @property
    def key(self) -> str:
        return self.name.lower()


RISK_LABELS = {
    Risk.LOW: "Low",
    Risk.MODERATE: "Moderate",
    Risk.HIGH: "High",
    Risk.SEVERE: "Severe",
    Risk.NO_TRAVEL: "No Travel",
}

WIND_BANDS = (25.0, 35.0, 45.0, 55.0)  # lower bound (inclusive) of Moderate..No Travel
RAIN_BANDS = (0.10, 0.25, 0.50)  # lower bound (inclusive) of Moderate..Severe
RAIN_NO_TRAVEL_ABOVE = 1.00
SNOW_BANDS = (0.5, 1.0, 2.0)
SNOW_NO_TRAVEL_ABOVE = 3.0

HEAVY_LOAD_NO_TRAVEL_LB = 30_000  # 45–54 mph above this → No Travel
HEAVY_LOAD_SEVERE_LB = 40_000  # 35–44 mph above this → Severe


def classify_wind(mph: float) -> Risk:
    level = Risk.LOW
    for i, lower in enumerate(WIND_BANDS):
        if mph >= lower:
            level = Risk(i + 1)
    return level


def _classify_precip(rate: float, bands: tuple[float, ...], no_travel_above: float) -> Risk:
    if rate > no_travel_above:
        return Risk.NO_TRAVEL
    level = Risk.LOW
    for i, lower in enumerate(bands):
        if rate >= lower:
            level = Risk(i + 1)
    return level


def classify_rain(in_per_hr: float) -> Risk:
    return _classify_precip(in_per_hr, RAIN_BANDS, RAIN_NO_TRAVEL_ABOVE)


def classify_snow(in_per_hr: float) -> Risk:
    return _classify_precip(in_per_hr, SNOW_BANDS, SNOW_NO_TRAVEL_ABOVE)


def apply_load_rules(wind_mph: float, load_lb: float) -> Risk:
    """Wind risk after the load-weight rules are applied."""
    base = classify_wind(wind_mph)
    if wind_mph >= 55:
        return Risk.NO_TRAVEL
    if 45 <= wind_mph < 55 and load_lb > HEAVY_LOAD_NO_TRAVEL_LB:
        return Risk.NO_TRAVEL
    if 35 <= wind_mph < 45 and load_lb > HEAVY_LOAD_SEVERE_LB:
        return max(base, Risk.SEVERE)
    return base


@dataclass(frozen=True)
class Assessment:
    level: Risk
    wind_level: Risk
    rain_level: Risk
    snow_level: Risk
    load_escalated: bool
    drivers: list[str] = field(default_factory=list)

    def as_dict(self) -> dict:
        return {
            "level": int(self.level),
            "label": self.level.label,
            "wind_level": int(self.wind_level),
            "rain_level": int(self.rain_level),
            "snow_level": int(self.snow_level),
            "load_escalated": self.load_escalated,
            "drivers": self.drivers,
        }


def assess(wind_mph: float, rain_in_hr: float, snow_in_hr: float, load_lb: float) -> Assessment:
    raw_wind = classify_wind(wind_mph)
    wind = apply_load_rules(wind_mph, load_lb)
    rain = classify_rain(rain_in_hr)
    snow = classify_snow(snow_in_hr)
    level = max(wind, rain, snow)

    drivers: list[str] = []
    if level > Risk.LOW:
        if wind == level:
            drivers.append("wind")
        if rain == level:
            drivers.append("rain")
        if snow == level:
            drivers.append("snow")
    return Assessment(
        level=level,
        wind_level=wind,
        rain_level=rain,
        snow_level=snow,
        load_escalated=wind > raw_wind,
        drivers=drivers,
    )


# --- Continuous index (used for the heatmap only) -----------------------------
# Maps each variable onto 0..4 so that the band edges land on whole numbers,
# then clamps the result into [level, level + 0.99] so floor(index) always equals
# the discrete level from `assess` (including load-rule escalations).

def _piecewise(value: float, knots: tuple[float, ...]) -> float:
    """knots[i] is the value at index i (0..4); linear in between, clamped."""
    if value <= knots[0]:
        return 0.0
    for i in range(1, len(knots)):
        if value < knots[i]:
            lo, hi = knots[i - 1], knots[i]
            return (i - 1) + (value - lo) / (hi - lo)
    return float(len(knots) - 1)


WIND_KNOTS = (0.0, 25.0, 35.0, 45.0, 55.0)
RAIN_KNOTS = (0.0, 0.10, 0.25, 0.50, 1.00)
SNOW_KNOTS = (0.0, 0.5, 1.0, 2.0, 3.0)


def _clamp_to_level(x: float, level: Risk) -> float:
    return round(min(max(x, float(level)), float(level) + 0.99), 3)


def continuous_index(wind_mph: float, rain_in_hr: float, snow_in_hr: float, load_lb: float) -> dict:
    a = assess(wind_mph, rain_in_hr, snow_in_hr, load_lb)
    wind = _clamp_to_level(_piecewise(wind_mph, WIND_KNOTS), a.wind_level)
    rain = _clamp_to_level(_piecewise(rain_in_hr, RAIN_KNOTS), a.rain_level)
    snow = _clamp_to_level(_piecewise(snow_in_hr, SNOW_KNOTS), a.snow_level)
    return {"risk": max(wind, rain, snow), "wind": wind, "rain": rain, "snow": snow}
