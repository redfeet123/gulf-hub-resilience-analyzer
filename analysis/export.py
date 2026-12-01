"""Export Gulf hub network data and closure simulation results to compact JSON."""

from __future__ import annotations

import json
import logging
from pathlib import Path
from typing import Any

try:
    from analysis.data import GULF_HUBS, load_global_network, load_gulf_network
    from analysis.network import build_network, compute_hub_metrics
    from analysis.simulate import simulate_closure
except ImportError:  # Allow running directly as `python analysis/export.py`
    from data import GULF_HUBS, load_global_network, load_gulf_network
    from network import build_network, compute_hub_metrics
    from simulate import simulate_closure

logger = logging.getLogger(__name__)

OUTPUT_DIR: Path = Path(__file__).resolve().parent.parent / "web" / "data"


def _write_compact_json(path: Path, payload: Any) -> int:
    """Serialize ``payload`` as compact JSON and return the written byte count."""
    path.parent.mkdir(parents=True, exist_ok=True)
    text = json.dumps(payload, separators=(",", ":"), ensure_ascii=False)
    path.write_text(text, encoding="utf-8")
    return path.stat().st_size


def export_all(output_dir: Path = OUTPUT_DIR) -> dict[str, int]:
    """Run network analysis and closure simulations for all Gulf hubs and export JSON."""
    airports_df, routes_df = load_gulf_network()
    graph = build_network(airports_df, routes_df)
    hubs_df = compute_hub_metrics(graph, routes_df)

    global_airports_df, global_routes_df = load_global_network()
    global_graph = build_network(global_airports_df, global_routes_df)
    gulf_destinations = [node for node in graph.nodes if node not in GULF_HUBS]

    airports_payload = [
        {
            "iata": row.IATA,
            "name": row.name,
            "city": row.city if isinstance(row.city, str) else "",
            "country": row.country if isinstance(row.country, str) else "",
            "lat": round(float(row.lat), 5),
            "lon": round(float(row.lon), 5),
            "is_hub": row.IATA in GULF_HUBS,
        }
        for row in airports_df.itertuples(index=False)
    ]

    routes_payload = [
        {
            "source": u,
            "destination": v,
            "weight": int(data.get("weight", 1)),
            "airlines": list(data.get("airlines", ())),
        }
        for u, v, data in sorted(graph.edges(data=True))
    ]

    single_carrier_by_hub: dict[str, int] = {
        hub: sum(
            1
            for nbr in graph.neighbors(hub)
            if graph[hub][nbr].get("weight", 1) == 1
        )
        for hub in GULF_HUBS
        if graph.has_node(hub)
    }

    hubs_payload = []
    for record in hubs_df.to_dict(orient="records"):
        hub_code = record["hub"]
        record["single_carrier_routes"] = single_carrier_by_hub.get(hub_code, 0)
        hubs_payload.append(record)

    closures_payload: dict[str, Any] = {}
    for hub in sorted(GULF_HUBS):
        if global_graph.has_node(hub):
            closures_payload[hub] = simulate_closure(
                global_graph,
                hub,
                target_destinations=gulf_destinations,
            )

    # Compact global adjacency + coordinates for browser-side multi-hub simulation.
    gulf_iata_set = set(airports_df["IATA"])
    global_adj = {
        node: sorted(global_graph.neighbors(node))
        for node in sorted(global_graph.nodes)
    }
    extra_coords = {
        node: [
            round(float(global_graph.nodes[node]["lat"]), 4),
            round(float(global_graph.nodes[node]["lon"]), 4),
            global_graph.nodes[node].get("name", ""),
        ]
        for node in sorted(global_graph.nodes)
        if node not in gulf_iata_set
    }

    files = {
        "airports.json": airports_payload,
        "routes.json": routes_payload,
        "hubs.json": hubs_payload,
        "closures.json": closures_payload,
        "global_graph.json": {"adj": global_adj, "extra_coords": extra_coords},
    }

    sizes: dict[str, int] = {}
    for filename, payload in files.items():
        target = output_dir / filename
        size = _write_compact_json(target, payload)
        sizes[filename] = size
        logger.info("Exported %s (%d bytes)", target, size)

    return sizes


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO, format="%(message)s")
    export_all()
