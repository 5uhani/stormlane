from django.conf import settings

from .base import HourlySeries, Place, ProviderError, RouteCandidate


def is_demo() -> bool:
    return settings.STORMLANE["PROVIDER_MODE"] == "demo"


def get_geocoder():
    from .demo import DemoGeocoder
    from .live import LiveGeocoder
    return DemoGeocoder() if is_demo() else LiveGeocoder()


def get_router():
    from .demo import DemoRouter
    from .live import LiveRouter
    return DemoRouter() if is_demo() else LiveRouter()


def get_weather():
    from .demo import DemoWeather
    from .live import LiveWeather
    return DemoWeather() if is_demo() else LiveWeather()


__all__ = ["HourlySeries", "Place", "ProviderError", "RouteCandidate",
           "get_geocoder", "get_router", "get_weather", "is_demo"]
