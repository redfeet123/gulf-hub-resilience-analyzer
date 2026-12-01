"""Build the Gulf hub route network graph and compute hub centrality metrics."""

from __future__ import annotations

import logging
from typing import Any

import networkx as nx
import pandas as pd

try:
    from analysis.data import GULF_HUBS, estimate_seats, load_gulf_network
except ImportError:  # Allow running directly as `python analysis/network.py`
    from data import GULF_HUBS, estimate_seats, load_gulf_network

logger = logging.getLogger(__name__)


def build_network(airports: pd.DataFrame, routes: pd.DataFrame) -> nx.Graph:
    """Build an undirected NetworkX graph with airports as nodes and routes as edges.

    Edge ``weight`` equals the number of distinct airlines operating between the
    two airports, and ``airlines`` stores the sorted tuple of airline codes.
    """
    graph = nx.Graph()

    for row in airports.itertuples(index=False):
        graph.add_node(
            row.IATA,
            name=row.name,
            city=row.city,
            country=row.country,
            lat=float(row.lat),
            lon=float(row.lon),
            is_hub=row.IATA in GULF_HUBS,
        )

    edge_airline_seats: dict[tuple[str, str], dict[str, int]] = {}
    for row in routes.itertuples(index=False):
        u, v = (row.source, row.destination) if row.source < row.destination else (row.destination, row.source)
        airline = str(row.airline)
        seats = estimate_seats(getattr(row, "equipment", ""))
        per_airline = edge_airline_seats.setdefault((u, v), {})
        per_airline[airline] = max(per_airline.get(airline, 0), seats)

    for (u, v), per_airline in edge_airline_seats.items():
        if graph.has_node(u) and graph.has_node(v):
            graph.add_edge(
                u,
                v,
                weight=len(per_airline),
                airlines=tuple(sorted(per_airline)),
                seats_est=sum(per_airline.values()),
            )

    return graph


def compute_hub_metrics(
    graph: nx.Graph,
    routes: pd.DataFrame,
    hubs: frozenset[str] = GULF_HUBS,
) -> pd.DataFrame:
    """Compute network metrics for each Gulf hub and return a ranked DataFrame."""
    # Share of shortest hop-count paths between all airport pairs that pass through each hub (bridge/transfer role).
    betweenness: dict[str, float] = nx.betweenness_centrality(graph, weight=None, normalized=True)

    rows: list[dict[str, Any]] = []
    for hub in sorted(hubs):
        if not graph.has_node(hub):
            continue

        # Number of unique airports directly connected to this hub by at least one flight.
        destinations_served = int(graph.degree(hub))

        # Fraction of shortest paths across the network that rely on this hub as a connecting stop.
        hub_betweenness = float(betweenness.get(hub, 0.0))

        # Number of distinct airlines operating at least one route into or out of this hub.
        hub_routes = routes[(routes["source"] == hub) | (routes["destination"] == hub)]
        num_airlines = int(hub_routes["airline"].nunique())

        # Number of distinct countries reachable via direct flights from this hub.
        neighbor_countries = {
            graph.nodes[nbr].get("country")
            for nbr in graph.neighbors(hub)
            if pd.notna(graph.nodes[nbr].get("country"))
        }
        num_countries = len(neighbor_countries)

        rows.append(
            {
                "hub": hub,
                "name": graph.nodes[hub].get("name", ""),
                "country": graph.nodes[hub].get("country", ""),
                "destinations_served": destinations_served,
                "betweenness_centrality": round(hub_betweenness, 4),
                "airlines": num_airlines,
                "countries_connected": num_countries,
            }
        )

    df = pd.DataFrame(rows)
    if not df.empty:
        df = df.sort_values(
            by=["destinations_served", "betweenness_centrality"],
            ascending=[False, False],
        ).reset_index(drop=True)
    return df


def format_ranked_table(metrics_df: pd.DataFrame) -> str:
    """Format the ranked hub metrics DataFrame as an aligned plain-text table."""
    if metrics_df.empty:
        return "No Gulf hub metrics available."
    ranked = metrics_df.copy()
    ranked.insert(0, "rank", range(1, len(ranked) + 1))
    return ranked.to_string(index=False)


def main() -> None:
    """Load Gulf network data, build the graph, and log the ranked hub metrics table."""
    airports, routes = load_gulf_network()
    graph = build_network(airports, routes)
    metrics_df = compute_hub_metrics(graph, routes)
    logger.info("\n%s", format_ranked_table(metrics_df))


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO, format="%(message)s")
    main()

