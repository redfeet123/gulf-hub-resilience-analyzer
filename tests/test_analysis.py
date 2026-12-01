"""Unit tests for the Gulf Hub Disruption Simulator analysis pipeline."""

from __future__ import annotations

from pathlib import Path

import pandas as pd
import pytest

from analysis.data import estimate_seats, load_raw_airports, load_raw_routes
from analysis.network import build_network, compute_hub_metrics
from analysis.simulate import haversine_km, simulate_closure


def test_estimate_seats() -> None:
    """Equipment codes map to sensible seat counts and average across mixed codes."""
    assert estimate_seats("388") == 480
    assert estimate_seats("320") == 165
    assert estimate_seats("388 320") == 322
    assert estimate_seats("") == 150
    assert estimate_seats(None) == 150


def test_load_raw_airports_and_routes_cleans_nulls_and_deduplicates(tmp_path: Path) -> None:
    """Raw OpenFlights loaders drop \\N IDs, normalize codes, and deduplicate routes."""
    airports_csv = tmp_path / "airports.dat"
    airports_csv.write_text(
        "\n".join(
            [
                '1,"Dubai Intl","Dubai","UAE","DXB","OMDB",25.2528,55.3644,62,4,"U","Asia/Dubai","airport","OurAirports"',
                '2,"Hamad Intl","Doha","Qatar","DOH","OTHH",25.2731,51.6081,13,3,"U","Asia/Qatar","airport","OurAirports"',
                '3,"No IATA","Nowhere","Nowhere","\\N","XXXX",10.0,10.0,0,0,"U","UTC","airport","OurAirports"',
            ]
        ),
        encoding="utf-8",
    )

    routes_csv = tmp_path / "routes.dat"
    routes_csv.write_text(
        "\n".join(
            [
                "EK,100,DXB,1,DOH,2,,0,77W",
                "EK,100,DXB,1,DOH,2,,0,77W",
                "QR,\\N,DOH,2,DXB,1,,0,320",
            ]
        ),
        encoding="utf-8",
    )

    airports = load_raw_airports(airports_csv)
    routes = load_raw_routes(routes_csv)

    assert list(airports["IATA"]) == ["DXB", "DOH"]
    assert len(routes) == 1
    assert routes.iloc[0]["airline"] == "EK"
    assert routes.iloc[0]["equipment"] == "77W"


def test_haversine_km_accuracy() -> None:
    """Great-circle distance between DXB and DOH is ~378 km."""
    dist = haversine_km(25.2528, 55.3644, 25.2731, 51.6081)
    assert 370.0 < dist < 385.0


def _sample_network() -> tuple[pd.DataFrame, pd.DataFrame]:
    airports = pd.DataFrame(
        [
            {"IATA": "DXB", "name": "Dubai", "city": "Dubai", "country": "UAE", "lat": 25.25, "lon": 55.36},
            {"IATA": "DOH", "name": "Doha", "city": "Doha", "country": "Qatar", "lat": 25.27, "lon": 51.61},
            {"IATA": "DEL", "name": "Delhi", "city": "Delhi", "country": "India", "lat": 28.56, "lon": 77.10},
            {"IATA": "ATQ", "name": "Amritsar", "city": "Amritsar", "country": "India", "lat": 31.71, "lon": 74.80},
            {"IATA": "LHR", "name": "London", "city": "London", "country": "UK", "lat": 51.47, "lon": -0.45},
            {"IATA": "ISO", "name": "Isolated", "city": "Iso", "country": "X", "lat": 10.0, "lon": 10.0},
        ]
    )
    routes = pd.DataFrame(
        [
            {"source": "DOH", "destination": "ATQ", "airline": "QR", "equipment": "320"},
            {"source": "DOH", "destination": "LHR", "airline": "QR", "equipment": "77W"},
            {"source": "DXB", "destination": "LHR", "airline": "EK", "equipment": "388"},
            {"source": "DXB", "destination": "DEL", "airline": "EK", "equipment": "77W"},
            {"source": "DEL", "destination": "ATQ", "airline": "AI", "equipment": "320"},
            {"source": "DXB", "destination": "ISO", "airline": "FZ", "equipment": "738"},
        ]
    )
    return airports, routes


def test_compute_hub_metrics_and_simulate_closure() -> None:
    """Closing DOH reroutes ATQ via DXB->DEL->ATQ and keeps LHR as a 0-stop backup."""
    airports, routes = _sample_network()
    graph = build_network(airports, routes)
    hubs = frozenset({"DXB", "DOH"})

    metrics = compute_hub_metrics(graph, routes, hubs=hubs)
    assert set(metrics["hub"]) == {"DXB", "DOH"}

    doh_closure = simulate_closure(
        graph,
        "DOH",
        hubs=hubs,
        target_destinations=["ATQ", "LHR", "ISO"],
    )
    assert doh_closure["summary"]["unreachable_count"] == 0
    assert doh_closure["summary"]["extra_stops_count"] == 1
    assert doh_closure["summary"]["unaffected_count"] == 1
    assert doh_closure["summary"]["top_reroute_hub"] == "DXB"
    assert doh_closure["summary"]["est_seats_disrupted"] == 165 + 350

    atq = doh_closure["affected_destinations"][0]
    assert atq["iata"] == "ATQ"
    assert atq["detour_path"] == ["DXB", "DEL", "ATQ"]
    assert atq["lost_airlines"] == ["QR"]
    assert atq["detour_airlines"] == [["EK"], ["AI"]]

    lhr = doh_closure["unaffected_destinations"][0]
    assert lhr["iata"] == "LHR"
    assert lhr["status"] == "direct_backup"
    assert lhr["detour_path"] == ["DXB", "LHR"]


def test_simulate_multi_hub_closure() -> None:
    """Closing both DXB and DOH leaves all target destinations unreachable."""
    airports, routes = _sample_network()
    graph = build_network(airports, routes)
    hubs = frozenset({"DXB", "DOH"})

    both_closed = simulate_closure(
        graph,
        ["DXB", "DOH"],
        hubs=hubs,
        target_destinations=["ATQ", "LHR", "ISO"],
    )
    assert both_closed["hub"] == "DOH+DXB"
    assert both_closed["summary"]["unreachable_count"] == 3
    assert both_closed["summary"]["extra_stops_count"] == 0

