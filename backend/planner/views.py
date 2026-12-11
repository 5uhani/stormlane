import logging

from rest_framework.decorators import api_view
from rest_framework.response import Response

from .serializers import HeatmapRequestSerializer, PlanRequestSerializer
from .services.heatmap import build_heatmap
from .services.planner import TripRequest, plan_trip, validate_departure
from .services.providers import ProviderError, get_geocoder, is_demo

log = logging.getLogger(__name__)


def _error(message: str, status: int, **extra) -> Response:
    return Response({"error": message, **extra}, status=status)


@api_view(["GET"])
def health(request):
    return Response({"ok": True, "demo": is_demo()})


@api_view(["GET"])
def geocode(request):
    q = request.query_params.get("q", "").strip()
    if len(q) < 2:
        return Response({"results": []})
    try:
        places = get_geocoder().search(q)
    except ProviderError as exc:
        return _error(str(exc), 502)
    return Response({"results": [p.as_dict() for p in places]})


@api_view(["POST"])
def plan(request):
    s = PlanRequestSerializer(data=request.data)
    if not s.is_valid():
        return _error("Check the trip details.", 400, fields=s.errors)
    data = s.validated_data
    if msg := validate_departure(data["departure"]):
        return _error(msg, 400, fields={"departure": [msg]})
    try:
        result = plan_trip(TripRequest(
            origin=dict(data["origin"]),
            destination=dict(data["destination"]),
            departure=data["departure"],
            load_lb=data["load_lb"],
            interval_mi=int(data["interval_mi"]),
        ))
    except ProviderError as exc:
        log.warning("plan failed: %s", exc)
        return _error(str(exc), 502)
    return Response(result)


@api_view(["POST"])
def heatmap(request):
    s = HeatmapRequestSerializer(data=request.data)
    if not s.is_valid():
        return _error("Invalid heatmap request.", 400, fields=s.errors)
    d = s.validated_data
    lines = [[(p[0], p[1]) for p in line] for line in d["lines"]]
    try:
        return Response(build_heatmap(lines, d["departure"].timestamp(), d["load_lb"]))
    except ProviderError as exc:
        return _error(str(exc), 502)
