"""Weather heatmap along the trip corridor, 0–48 h after departure.

A regular grid is laid over the routes' bounding box (rows evenly spaced in
Web Mercator so the frontend can stretch it straight onto the map as an
image). Only cells within the corridor around any route get weather; the
distance of every cell to the nearest route is returned so the client can
fade the field out smoothly at the corridor edge.
"""

from __future__ import annotations

import math

import numpy as np

from .geo import EARTH_RADIUS_MI, LonLat, lat_to_merc_y, merc_y_to_lat
from .providers import get_weather
from .providers.base import HOUR
from .risk import continuous_index

HOURS = 48
TARGET_CELLS = 560


def _grid(lines: list[list[LonLat]]):
    lons = [p[0] for line in lines for p in line]
    lats = [p[1] for line in lines for p in line]
    span = max(max(lons) - min(lons), max(lats) - min(lats))
    pad = max(0.7, span * 0.12)
    west, east = min(lons) - pad, max(lons) + pad
    south, north = max(min(lats) - pad, -80), min(max(lats) + pad, 80)
    y_s, y_n = lat_to_merc_y(south), lat_to_merc_y(north)
    wx, wy = math.radians(east - west), y_n - y_s
    cell = math.sqrt(wx * wy / TARGET_CELLS)
    nx = max(8, int(math.ceil(wx / cell)) + 1)
    ny = max(8, int(math.ceil(wy / cell)) + 1)
    grid_lon = np.linspace(west, east, nx)
    grid_lat = np.array([merc_y_to_lat(y) for y in np.linspace(y_n, y_s, ny)])  # row 0 = north
    return west, east, north, south, nx, ny, grid_lon, grid_lat


def _distance_to_routes(glon: np.ndarray, glat: np.ndarray, lines: list[list[LonLat]]) -> np.ndarray:
    """Miles from each grid point to the nearest route vertex (equirectangular)."""
    pts = np.array([p for line in lines for p in line])
    lat0 = math.radians(float(np.mean(pts[:, 1])))
    px = np.radians(pts[:, 0]) * math.cos(lat0)
    py = np.radians(pts[:, 1])
    gx = np.radians(glon) * math.cos(lat0)
    gy = np.radians(glat)
    best = np.full(gx.shape, np.inf)
    for start in range(0, len(px), 2000):  # chunk to bound memory
        dx = gx[:, None] - px[None, start:start + 2000]
        dy = gy[:, None] - py[None, start:start + 2000]
        best = np.minimum(best, np.sqrt(dx * dx + dy * dy).min(axis=1))
    return best * EARTH_RADIUS_MI


def build_heatmap(lines: list[list[LonLat]], departure_epoch: float, load_lb: float) -> dict:
    west, east, north, south, nx, ny, grid_lon, grid_lat = _grid(lines)
    glon, glat = np.meshgrid(grid_lon, grid_lat)  # shape (ny, nx)
    glon, glat = glon.ravel(), glat.ravel()
    dist = _distance_to_routes(glon, glat, lines)

    span_mi = (east - west) * 69 * math.cos(math.radians((north + south) / 2))
    corridor_mi = float(min(85.0, max(30.0, span_mi * 0.09)))
    cell_mi = span_mi / max(1, nx - 1)
    active = np.nonzero(dist <= corridor_mi + 1.5 * cell_mi)[0]

    t0 = int(departure_epoch // HOUR * HOUR)
    series = get_weather().fetch([(float(glat[k]), float(glon[k])) for k in active], t0, t0 + HOURS * HOUR)

    # risk = composite continuous index (load rules applied), ×100 as ints to keep JSON small.
    layers = {name: [] for name in ("risk", "wind_mph", "wind_dir", "rain_in", "snow_in")}
    cells = []
    for k, s in zip(active, series):
        if s is None:
            continue
        cells.append(int(k))
        rows = {name: [] for name in layers}
        for h in range(HOURS + 1):
            w = s.sample(t0 + h * HOUR)
            if w is None:  # past the forecast horizon: repeat the last known hour
                w = s.sample(s.t0 + (len(s) - 1) * HOUR)
            idx = continuous_index(w["wind_mph"], w["rain_in"], w["snow_in"], load_lb)
            rows["risk"].append(round(idx["risk"] * 100))
            rows["wind_mph"].append(round(w["wind_mph"]))
            rows["wind_dir"].append(round(w["wind_dir"]))
            rows["rain_in"].append(round(w["rain_in"], 2))
            rows["snow_in"].append(round(w["snow_in"], 1))
        for name in layers:
            layers[name].append(rows[name])

    return {
        "bounds": {"west": west, "east": east, "north": north, "south": south},
        "nx": nx,
        "ny": ny,
        "t0": t0,
        "hours": HOURS,
        "corridor_mi": round(corridor_mi, 1),
        "distance_mi": [round(float(d), 1) for d in dist],
        "cells": cells,
        "layers": layers,
    }
