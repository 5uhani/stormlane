"""Live providers against recorded-shape responses (no network)."""

from datetime import datetime, timezone

import pytest

from planner.services.providers import live


@pytest.fixture
def fake_get(monkeypatch):
    calls = []

    def install(handler):
        def _get(url, params, what):
            calls.append((url, params))
            return handler(url, params)
        monkeypatch.setattr(live, "_get_json", _get)
        return calls
    return install


def osrm_route(coords, duration, roads):
    n = len(coords) - 1
    return {
        "geometry": {"coordinates": coords},
        "distance": 100_000.0,
        "duration": duration,
        "legs": [{
            "annotation": {"duration": [duration / n] * n},
            "steps": [{"ref": r, "name": "", "distance": d} for r, d in roads],
        }],
    }


def test_osrm_parses_routes_and_adds_detours(fake_get):
    a = osrm_route([[-97, 32], [-98, 34], [-100, 36]], 7200, [("I-35", 9e4), ("US-287", 1e4)])

    def handler(url, params):
        if params["alternatives"] == "3":
            return {"code": "Ok", "routes": [a]}
        # detour via a sideways point → a clearly different corridor
        lon = float(url.split("/")[-1].split(";")[1].split(",")[0])
        return {"code": "Ok", "routes": [osrm_route([[-97, 32], [lon, 34.2], [-100, 36]], 8000, [("US-81", 5e4)])]}

    calls = fake_get(handler)
    routes = live.LiveRouter().routes((-97, 32), (-100, 36))
    assert len(routes) == 3
    assert routes[0].roads == ["I-35", "US-287"]
    assert routes[0].segment_seconds == [3600, 3600]
    assert routes[1].source == "osrm-via"
    assert len(calls) == 3


def test_osrm_error_surfaces_message(fake_get):
    fake_get(lambda u, p: {"code": "NoRoute", "message": "Impossible route"})
    with pytest.raises(live.ProviderError, match="Impossible route"):
        live.LiveRouter().routes((-97, 32), (-100, 36))


def test_open_meteo_units_and_multi_location(fake_get):
    t0 = int(datetime.now(timezone.utc).replace(minute=0, second=0, microsecond=0).timestamp())

    def loc(wind):
        return {"hourly": {
            "time": [t0, t0 + 3600],
            "wind_speed_10m": [wind, wind + 10],
            "wind_gusts_10m": [wind + 5, wind + 15],
            "wind_direction_10m": [270, 280],
            "rain": [0.0, 12.7],      # mm
            "showers": [0.0, 12.7],   # mm → 1.0 in total
            "snowfall": [2.54, None],  # cm → 1.0 in; None treated as 0
        }}

    calls = fake_get(lambda u, p: [loc(10), loc(40)])
    series = live.LiveWeather().fetch([(35.0, -97.0), (36.0, -98.0)], t0, t0 + 3600)
    assert calls[0][1]["wind_speed_unit"] == "mph"
    s0, s1 = series
    assert s0.wind_mph == [10, 20] and s1.wind_mph == [40, 50]
    assert s0.rain_in[1] == pytest.approx(1.0)
    assert s0.snow_in == [pytest.approx(1.0), 0.0]
    assert s0.sample(t0 + 1800)["rain_in"] == pytest.approx(1.0)


def test_open_meteo_dedupes_nearby_points(fake_get):
    t0 = int(datetime.now(timezone.utc).timestamp()) // 3600 * 3600
    one = {"hourly": {"time": [t0], "wind_speed_10m": [5], "wind_gusts_10m": [8], "wind_direction_10m": [0],
                      "rain": [0], "showers": [0], "snowfall": [0]}}
    calls = fake_get(lambda u, p: one)
    out = live.LiveWeather().fetch([(35.0001, -97.0001), (35.0002, -97.0002)], t0, t0)
    assert len(calls) == 1 and calls[0][1]["latitude"] == "35.00"
    assert out[0] is out[1]
