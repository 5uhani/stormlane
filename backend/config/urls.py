from django.conf import settings
from django.urls import path, re_path
from django.views.generic import TemplateView

from planner import views

urlpatterns = [
    path("api/health", views.health),
    path("api/geocode", views.geocode),
    path("api/plan", views.plan),
    path("api/heatmap", views.heatmap),
]

# In production Django serves the built React app (WhiteNoise serves its assets).
if (settings.FRONTEND_DIST / "index.html").exists():
    urlpatterns.append(re_path(r"^(?!api/).*$", TemplateView.as_view(template_name="index.html")))
