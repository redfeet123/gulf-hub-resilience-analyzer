"""Simulate Gulf hub closures and measure network disruption."""

from __future__ import annotations

import logging
import math
from collections import Counter
from collections.abc import Iterable
from typing import Any

import networkx as nx

try:
    from analysis.data import GULF_HUBS
except ImportError:  # Allow running directly as `python analysis/simulate.py`
    from data import GULF_HUBS

logger = logging.getLogger(__name__)

EARTH_RADIUS_KM = 6371.0


def haversine_km(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    """Return great-circle distance in kilometers between two lat/lon points."""
    phi1 = math.radians(lat1)
    phi2 = math.radians(lat2)
    d_phi = math.radians(lat2 - lat1)
    d_lam = math.radians(lon2 - lon1)
    a = (
        math.sin(d_phi / 2.0) ** 2
        + math.cos(phi1) * math.cos(phi2) * math.sin(d_lam / 2.0) ** 2
    )
    return 2.0 * EARTH_RADIUS_KM * math.asin(min(1.0, math.sqrt(a)))


def _path_distance_km(graph: nx.Graph, path: list[str]) -> float:
    """Sum Haversine leg distances along a node path in ``graph``."""
    total = 0.0
    for u, v in zip(path, path[1:]):
        nu, nv = graph.nodes[u], graph.nodes[v]
        total += haversine_km(nu["lat"], nu["lon"], nv["lat"], nv["lon"])
    return total


def _multi_source_hops(graph: nx.Graph, sources: list[str]) -> dict[str, int]:
    """Return minimum hop distance from any node in ``sources`` to each reachable node."""
    valid_sources = [node for node in sources if graph.has_node(node)]
    if not valid_sources:
        return {}
    lengths: dict[str, int] = nx.multi_source_dijkstra_path_length(
        graph, valid_sources, weight=None
    )
    return {node: int(dist) for node, dist in lengths.items()}


def simulate_closure(
    graph: nx.Graph,
    hub: str | Iterable[str],
    hubs: frozenset[str] = GULF_HUBS,
    target_destinations: Iterable[str] | None = None,
) -> dict[str, Any]:
    """Remove one or more hubs from ``graph`` and quantify network disruption.

    Args:
        graph: Undirected airport route graph.
        hub: Single IATA hub code or iterable of IATA hub codes to close.
        hubs: Set of all Gulf hub IATA codes.
        target_destinations: Optional subset of destination IATA codes to evaluate.
            Defaults to all non-hub nodes in ``graph``.

    Returns:
        Dictionary containing summary disruption metrics, affected destinations
        with stops before/after, detour path, detour distance penalty, top reroute
        hub, and removed routes.
    """
    closed_hubs = [hub] if isinstance(hub, str) else sorted(set(hub))
    for h in closed_hubs:
        if not graph.has_node(h):
            raise ValueError(f"Hub {h!r} is not present in the network graph.")

    closed_set = set(closed_hubs)
    all_hubs = [h for h in sorted(hubs) if graph.has_node(h)]
    remaining_hubs = [h for h in all_hubs if h not in closed_set]

    removed_routes: list[dict[str, str]] = []
    seen_removed: set[tuple[str, str]] = set()
    for closed in closed_hubs:
        for nbr in sorted(graph.neighbors(closed)):
            edge_key = (closed, nbr) if closed < nbr else (nbr, closed)
            if edge_key not in seen_removed:
                seen_removed.add(edge_key)
                removed_routes.append({"source": closed, "destination": nbr})

    hops_before = _multi_source_hops(graph, all_hubs)

    reduced_graph = graph.copy()
    reduced_graph.remove_nodes_from(closed_hubs)

    hops_after = _multi_source_hops(reduced_graph, remaining_hubs)

    per_hub_hops: dict[str, dict[str, int]] = {
        rem_hub: {
            node: int(dist)
            for node, dist in nx.single_source_shortest_path_length(
                reduced_graph, rem_hub
            ).items()
        }
        for rem_hub in remaining_hubs
    }

    unreachable_destinations: list[dict[str, Any]] = []
    extra_stops_destinations: list[dict[str, Any]] = []
    unaffected_destinations: list[dict[str, Any]] = []
    affected_destinations: list[dict[str, Any]] = []
    reroutes_by_hub: Counter[str] = Counter()

    if target_destinations is not None:
        non_hub_nodes = sorted(
            node
            for node in set(target_destinations)
            if node not in closed_set and node not in hubs and graph.has_node(node)
        )
    else:
        non_hub_nodes = sorted(
            node for node in graph.nodes if node not in closed_set and node not in hubs
        )

    for dest in non_hub_nodes:
        before_hop = hops_before.get(dest)
        if before_hop is None:
            continue

        original_hubs = [h for h in closed_hubs if graph.has_edge(h, dest)]
        lost_airlines = sorted(
            {
                airline
                for h in original_hubs
                for airline in graph[h][dest].get("airlines", ())
            }
        )

        stops_before = max(0, before_hop - 1)
        after_hop = hops_after.get(dest)

        if after_hop is None:
            record = {
                "iata": dest,
                "name": graph.nodes[dest].get("name", ""),
                "country": graph.nodes[dest].get("country", ""),
                "stops_before": stops_before,
                "stops_after": None,
                "added_stops": None,
                "original_hubs": original_hubs,
                "detour_path": None,
                "lost_airlines": lost_airlines,
                "detour_airlines": None,
                "extra_km": None,
                "extra_pct": None,
                "status": "unreachable",
            }
            unreachable_destinations.append(record)
            affected_destinations.append(record)
            continue

        stops_after = max(0, after_hop - 1)
        if stops_after > stops_before:
            added_stops = stops_after - stops_before
            candidate_hubs = [
                rem_hub
                for rem_hub in remaining_hubs
                if per_hub_hops[rem_hub].get(dest) == after_hop
            ]
            detour_path: list[str] | None = None
            detour_airlines: list[list[str]] | None = None
            extra_km: int | None = None
            extra_pct: float | None = None

            if candidate_hubs:
                chosen_hub = max(
                    candidate_hubs,
                    key=lambda h: (reduced_graph.degree(h), h),
                )
                reroutes_by_hub[chosen_hub] += 1
                shortest_paths = list(
                    nx.all_shortest_paths(reduced_graph, chosen_hub, dest)
                )
                detour_path = min(
                    shortest_paths,
                    key=lambda p: _path_distance_km(reduced_graph, p),
                )
                detour_airlines = [
                    list(reduced_graph[u][v].get("airlines", ()))
                    for u, v in zip(detour_path, detour_path[1:])
                ]
                detour_km = _path_distance_km(reduced_graph, detour_path)

                direct_closed_hubs = [
                    h for h in closed_hubs if graph.has_edge(h, dest)
                ]
                baseline_hubs = direct_closed_hubs or [
                    h for h in all_hubs if graph.has_edge(h, dest)
                ]
                if baseline_hubs:
                    direct_km = min(
                        _path_distance_km(graph, [h, dest]) for h in baseline_hubs
                    )
                    delta_km = max(0.0, detour_km - direct_km)
                    extra_km = round(delta_km)
                    extra_pct = (
                        round((delta_km / direct_km) * 100.0, 1)
                        if direct_km > 0
                        else 0.0
                    )

            record = {
                "iata": dest,
                "name": graph.nodes[dest].get("name", ""),
                "country": graph.nodes[dest].get("country", ""),
                "stops_before": stops_before,
                "stops_after": stops_after,
                "added_stops": added_stops,
                "original_hubs": original_hubs,
                "detour_path": detour_path,
                "lost_airlines": lost_airlines,
                "detour_airlines": detour_airlines,
                "extra_km": extra_km,
                "extra_pct": extra_pct,
                "status": "extra_stops",
            }
            extra_stops_destinations.append(record)
            affected_destinations.append(record)
        elif lost_airlines:
            # Destination was directly served by a closed hub and stays 0-stop via another Gulf hub.
            direct_backups = [
                rem_hub
                for rem_hub in remaining_hubs
                if reduced_graph.has_edge(rem_hub, dest)
            ]
            if direct_backups:
                chosen_backup = max(
                    direct_backups,
                    key=lambda h: (reduced_graph.degree(h), h),
                )
                backup_airlines = [
                    list(reduced_graph[chosen_backup][dest].get("airlines", ()))
                ]
                unaffected_destinations.append(
                    {
                        "iata": dest,
                        "name": graph.nodes[dest].get("name", ""),
                        "country": graph.nodes[dest].get("country", ""),
                        "stops_before": stops_before,
                        "stops_after": 0,
                        "added_stops": 0,
                        "original_hubs": original_hubs,
                        "detour_path": [chosen_backup, dest],
                        "lost_airlines": lost_airlines,
                        "detour_airlines": backup_airlines,
                        "extra_km": 0,
                        "extra_pct": 0.0,
                        "status": "direct_backup",
                    }
                )

    avg_added_stops = (
        round(
            sum(item["added_stops"] for item in extra_stops_destinations)
            / len(extra_stops_destinations),
            2,
        )
        if extra_stops_destinations
        else 0.0
    )

    km_values = [
        item["extra_km"]
        for item in extra_stops_destinations
        if item["extra_km"] is not None
    ]
    avg_extra_km = round(sum(km_values) / len(km_values)) if km_values else 0

    top_reroute_hub: str | None = None
    top_reroute_count = 0
    top_reroute_load_pct = 0.0
    if reroutes_by_hub:
        top_reroute_hub, top_reroute_count = reroutes_by_hub.most_common(1)[0]
        base_deg = reduced_graph.degree(top_reroute_hub)
        if base_deg > 0:
            top_reroute_load_pct = round((top_reroute_count / base_deg) * 100.0, 1)

    est_seats_disrupted = sum(
        int(graph[r["source"]][r["destination"]].get("seats_est", 0))
        for r in removed_routes
        if graph.has_edge(r["source"], r["destination"])
    )

    return {
        "hub": closed_hubs[0] if len(closed_hubs) == 1 else "+".join(closed_hubs),
        "closed_hubs": closed_hubs,
        "summary": {
            "routes_removed_count": len(removed_routes),
            "est_seats_disrupted": est_seats_disrupted,
            "unreachable_count": len(unreachable_destinations),
            "extra_stops_count": len(extra_stops_destinations),
            "unaffected_count": len(unaffected_destinations),
            "affected_count": len(affected_destinations),
            "avg_added_stops": avg_added_stops,
            "avg_extra_km": avg_extra_km,
            "top_reroute_hub": top_reroute_hub,
            "top_reroute_count": top_reroute_count,
            "top_reroute_load_pct": top_reroute_load_pct,
        },
        "reroutes_by_hub": dict(reroutes_by_hub.most_common()),
        "affected_destinations": affected_destinations,
        "unaffected_destinations": unaffected_destinations,
        "routes_removed": removed_routes,
    }
