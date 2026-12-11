from datetime import datetime, timedelta, timezone

import pytest

from planner.services.geo import build_track
from planner.services.providers.base import HourlySeries
from planner.services.recommend import RouteSummary, explain, rank, summarize
from planner.services.risk import Risk
from planner.services.sampling import assess_checkpoints, place_checkpoints


def straight_track(miles: float, mph: float = 50):
    # ~69 mi per degree of latitude along a meridian
    n = 200
    coords = [(-100.0, 35.0 + miles / 69.05 * i / n) for i in range(n + 1)]
    t = build_track(coords, None, miles / mph * 3600)
    return t


@pytest.mark.parametrize("interval", [10, 25, 50])
def test_checkpoints_spacing_and_owned_miles_sum_to_route(interval):
    track = straight_track(123)
    cps = place_checkpoints(track, interval)
    assert cps[0].mile == 0 and cps[-1].mile == pytest.approx(track.total_miles)
    gaps = [b.mile - a.mile for a, b in zip(cps, cps[1:-1])]
    assert all(g == pytest.approx(interval) for g in gaps)
    assert sum(c.owned_mi for c in cps) == pytest.approx(track.total_miles)


def test_checkpoint_eta_follows_segment_durations():
    coords = [(-100, 35), (-100, 36), (-100, 37)]
    # first half slow (2 h), second half fast (1 h)
    track = build_track(coords, [7200, 3600], 10800)
    cps = place_checkpoints(track, 10)
    half = min(cps, key=lambda c: abs(c.mile - track.total_miles / 2))
    assert half.eta_s == pytest.approx(7200, rel=0.03)
    assert cps[-1].eta_s == pytest.approx(10800)


def test_truck_speed_factor_scales_time():
    coords = [(-100, 35), (-100, 36)]
    assert build_track(coords, [3600], 3600, time_factor=1.2).total_seconds == pytest.approx(4320)


def series(values_wind, t0=0, rain=None):
    n = len(values_wind)
    dirs = [350, 10] * (n // 2) + [0] * (n % 2)
    return HourlySeries(t0=t0, wind_mph=values_wind, gust_mph=values_wind, wind_dir=dirs,
                        rain_in=rain or [0] * n, snow_in=[0] * n)


def test_sample_interpolates_wind_and_buckets_precip():
    s = series([10, 30, 50], rain=[0.0, 0.2, 0.6])
    w = s.sample(1800)  # 00:30
    assert w["wind_mph"] == 20  # linear between 10 and 30
    assert w["rain_in"] == 0.2  # the hour ending 01:00 contains 00:30
    assert w["wind_dir"] in (0, 360)  # 350° → 10° goes through north
    assert s.sample(3600)["rain_in"] == 0.2
    assert s.sample(-1) is None and s.sample(3 * 3600) is None


def test_weather_sampled_at_each_checkpoint_eta():
    track = straight_track(100, mph=50)  # 2 h trip
    cps = place_checkpoints(track, 50)  # miles 0, 50, 100 → ETAs 0, 1h, 2h
    s = series([10, 40, 60])
    res = assess_checkpoints(cps, [s] * len(cps), departure_epoch=0, load_lb=10_000)
    assert [r.assessment.level for r in res] == [Risk.LOW, Risk.HIGH, Risk.NO_TRAVEL]
    summ = summarize(res, track.total_seconds, track.total_miles)
    assert summ.miles_by_level[Risk.HIGH] == pytest.approx(50, rel=0.01)
    assert summ.miles_by_level[Risk.NO_TRAVEL] == pytest.approx(25, rel=0.01)


def S(nt=0, sev=0, high=0, avg=0.0, dur=3600):
    m = {lvl: 0.0 for lvl in Risk}
    m[Risk.NO_TRAVEL], m[Risk.SEVERE], m[Risk.HIGH] = nt, sev, high
    return RouteSummary(m, 0, avg, None, dur, 100)


def test_ranking_priority_order():
    assert rank([S(sev=10), S(sev=5, high=80)]) == [1, 0]           # severe beats high
    assert rank([S(high=10, avg=0.2), S(high=5, avg=1.5)]) == [1, 0]  # high beats avg
    assert rank([S(avg=0.9, dur=100), S(avg=0.5, dur=9000)]) == [1, 0]  # avg beats time
    assert rank([S(dur=5000), S(dur=4000)]) == [1, 0]                  # time last
    assert rank([S(nt=1), S(sev=90)]) == [1, 0]                        # No Travel is worst
    assert rank([S(sev=10.02), S(sev=10.04, dur=10)]) == [1, 0]        # float noise ignored


def test_explain_names_the_deciding_criterion():
    assert "Severe" in explain(S(sev=2), S(sev=14), "Route B")
    assert "faster" in explain(S(dur=3600), S(dur=7200), "Route C")


def test_api_plan_in_demo_mode(client, settings):
    settings.STORMLANE = {**settings.STORMLANE, "PROVIDER_MODE": "demo"}
    dep = (datetime.now(timezone.utc) + timedelta(hours=2)).isoformat()
    body = {
        "origin": {"lat": 32.7767, "lon": -96.797, "label": "Dallas"},
        "destination": {"lat": 39.7392, "lon": -104.9903, "label": "Denver"},
        "departure": dep, "load_lb": 42000, "interval_mi": 25,
    }
    r = client.post("/api/plan", body, content_type="application/json")
    assert r.status_code == 200, r.content
    data = r.json()
    assert len(data["routes"]) == 3
    assert sum(rt["recommended"] for rt in data["routes"]) == 1
    rec = next(rt for rt in data["routes"] if rt["recommended"])
    assert rec["id"] == data["recommendation"]["route_id"] and rec["rank"] == 1
    assert len(data["departure_scan"]["slots"]) == 25

    lines = [rt["geometry"]["coordinates"][::10] for rt in data["routes"]]
    h = client.post("/api/heatmap", {"lines": lines, "departure": dep, "load_lb": 42000},
                    content_type="application/json")
    assert h.status_code == 200
    hm = h.json()
    assert len(hm["distance_mi"]) == hm["nx"] * hm["ny"]
    assert all(len(row) == 49 for row in hm["layers"]["risk"])


def test_api_rejects_bad_input(client):
    r = client.post("/api/plan", {"load_lb": -5}, content_type="application/json")
    assert r.status_code == 400 and "fields" in r.json()
