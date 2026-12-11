import pytest

from planner.services.risk import (
    Risk,
    apply_load_rules,
    assess,
    classify_rain,
    classify_snow,
    classify_wind,
    continuous_index,
)


@pytest.mark.parametrize("mph,level", [
    (0, Risk.LOW), (24.9, Risk.LOW), (25, Risk.MODERATE), (34.9, Risk.MODERATE),
    (35, Risk.HIGH), (44.9, Risk.HIGH), (45, Risk.SEVERE), (54.9, Risk.SEVERE),
    (55, Risk.NO_TRAVEL), (80, Risk.NO_TRAVEL),
])
def test_wind_bands(mph, level):
    assert classify_wind(mph) == level


@pytest.mark.parametrize("rate,level", [
    (0, Risk.LOW), (0.099, Risk.LOW), (0.10, Risk.MODERATE), (0.249, Risk.MODERATE),
    (0.25, Risk.HIGH), (0.499, Risk.HIGH), (0.50, Risk.SEVERE), (1.00, Risk.SEVERE),
    (1.001, Risk.NO_TRAVEL),
])
def test_rain_bands(rate, level):
    assert classify_rain(rate) == level


@pytest.mark.parametrize("rate,level", [
    (0.49, Risk.LOW), (0.5, Risk.MODERATE), (1.0, Risk.HIGH), (2.0, Risk.SEVERE),
    (3.0, Risk.SEVERE), (3.01, Risk.NO_TRAVEL),
])
def test_snow_bands(rate, level):
    assert classify_snow(rate) == level


@pytest.mark.parametrize("mph,load,level", [
    (55, 0, Risk.NO_TRAVEL),            # ≥55 mph → No Travel for any load
    (50, 30_000, Risk.SEVERE),          # exactly 30k is not ">30,000"
    (50, 30_001, Risk.NO_TRAVEL),       # 45–54 + >30k → No Travel
    (40, 40_000, Risk.HIGH),            # exactly 40k is not ">40,000"
    (40, 40_001, Risk.SEVERE),          # 35–44 + >40k → Severe
    (34, 80_000, Risk.MODERATE),        # below 35 mph load doesn't matter
])
def test_load_rules(mph, load, level):
    assert apply_load_rules(mph, load) == level


def test_assess_takes_worst_factor_and_reports_drivers():
    a = assess(wind_mph=20, rain_in_hr=0.6, snow_in_hr=0.0, load_lb=10_000)
    assert a.level == Risk.SEVERE and a.drivers == ["rain"]
    b = assess(wind_mph=40, rain_in_hr=0.3, snow_in_hr=0, load_lb=45_000)
    assert b.level == Risk.SEVERE and b.load_escalated and b.drivers == ["wind"]


def test_continuous_index_floors_to_discrete_level():
    for wind in range(0, 70, 3):
        for load in (0, 35_000, 45_000):
            for rain in (0, 0.12, 0.3, 0.7, 1.2):
                idx = continuous_index(wind, rain, 0.0, load)["risk"]
                assert int(idx) == assess(wind, rain, 0.0, load).level
