# Gulf Hub Disruption Simulator

An interactive network resilience analyzer for the 11 major Gulf aviation hubs (`DXB`, `DWC`, `AUH`, `SHJ`, `DOH`, `JED`, `RUH`, `DMM`, `MCT`, `KWI`, `BAH`).

![Gulf Hub Disruption Simulator Dashboard](docs/screenshot-placeholder.png)
*(Replace `docs/screenshot-placeholder.png` with a screenshot of the live dashboard.)*

---

## Business Question

**What happens to regional and global connectivity if one or more Gulf aviation hubs suddenly shut down—which destinations are cut off, which require extra stops, and which neighboring hubs absorb the displaced traffic?**

---

## Data Source & Limitations

- **Source**: [OpenFlights](https://openflights.org/data.html) `airports.dat` and `routes.dat` (raw GitHub snapshot).
- **Scope**: Filtered to `267` airports, `2,936` routes, and `123` airlines connected to the 11 Gulf hubs, with full global route connectivity retained for shortest-path detour calculations.
- **Limitations**:
  - OpenFlights is a **static historical route snapshot**, not live flight schedules, seat capacities, or passenger demand (`PNR`/`MIDT`).
  - All metrics measure **structural network connectivity** (routes, carriers, hop counts, and great-circle detour distance) rather than passenger volume or revenue.

---

## Method

1. **Graph Construction** ([analysis/network.py](analysis/network.py)):
   - Undirected NetworkX graph with airports as nodes and direct routes as edges weighted by the number of operating airlines.
2. **Hub Centrality & Coverage Metrics** ([analysis/network.py](analysis/network.py)):
   - **Destinations served (degree)**: Unique airports directly connected to each hub.
   - **Betweenness centrality**: Normalized share of unweighted shortest paths across the network passing through each hub (measures transfer/bridge importance).
   - **Airlines & countries connected**: Distinct carriers and destination countries served directly from each hub.
3. **Closure Simulation** ([analysis/simulate.py](analysis/simulate.py), [analysis/export.py](analysis/export.py)):
   - Removes one or more hubs from the global route graph and runs multi-source BFS from the remaining Gulf hubs.
   - Identifies **cut-off destinations** (unreachable), **extra-stop destinations** (e.g. `0 → 1` stop), the **geographically shortest** backup detour path (Haversine distance in km and `%` penalty), **lost vs. detour carriers**, and the remaining hub absorbing the most rerouted connections.
   - Exports compact JSON (`airports.json`, `routes.json`, `hubs.json`, `closures.json`, `global_graph.json`) to `web/data/`.

---

## Key Findings

| Closed Hub | Routes Removed | Cut Off | Added Stops (+1) | Total Affected | Avg Detour (km) | Top Absorbing Hub |
|---|---:|---:|---:|---:|---:|---|
| **DXB** (Dubai) | 185 | 2 | 44 | 46 | 375 km | **DOH** (43) |
| **JED** (Jeddah) | 108 | 1 | 14 | 15 | 789 km | **DXB** (14) |
| **DOH** (Doha) | 117 | 0 | 9 | 9 | 130 km | **DXB** (9) |

- **Extreme bridge concentration at DXB**: Dubai leads betweenness centrality at `0.4897` (185 destinations, 83 airlines, 86 countries)—more than double `JED` (`0.2009`) and `DOH` (`0.1778`). Closing `DXB` impacts `46` destinations, with `DOH` absorbing `43` of the `44` rerouted connections.
- **High regional redundancy for DOH**: Closing Doha cuts off `0` destinations globally because all `9` destinations without another direct Gulf flight can still be reached in `1` stop via `DXB` (for example, Amritsar `ATQ` reroutes via `DXB → DEL → ATQ`, adding `226 km` / `+9.6%`).
- **Jeddah's distinct network footprint**: `JED` ranks second in betweenness centrality (`0.2009`, `108` destinations) and leaves `15` destinations impacted (`1` cut off, `14` requiring `+1` stop via `DXB`).

---

## Business Recommendations

1. **Pre-stage recovery capacity at `DXB` and `DOH`**: Network operations teams should maintain reciprocal contingency and interline agreements between `DXB` and `DOH`, as they absorb the vast majority of each other's displaced spoke traffic (`43` and `9` destinations respectively).
2. **Mitigate single-carrier fragility**: Use the **Single-carrier routes only** filter to identify spoke routes served by a single airline; prioritize code-share partnerships on high-value single-carrier routes to avoid total loss of service during carrier-specific disruptions.
3. **Prioritize the 1–2 cut-off spokes in IROPS playbooks**: Destinations that become completely unreachable when `DXB` (2), `JED` (1), `RUH` (2), or `MCT` (1) close have zero fallback paths across the remaining Gulf hubs and require pre-arranged charter or third-party carrier agreements.
4. **Evaluate market-entry gaps**: Airlines looking to expand from secondary Gulf hubs can target the `44` `DXB`-dependent or `14` `JED`-dependent spokes that currently lack a competing direct Gulf flight.

---

## How to Run Locally

### 1. Regenerate analysis data (optional — pre-exported JSON is in `web/data/`)
```bash
python3 -m venv .venv
.venv/bin/pip install -r analysis/requirements.txt
.venv/bin/python analysis/export.py
```

### 2. Serve the static dashboard
```bash
python3 -m http.server 8765 --directory web
```
Open `http://localhost:8765/` in your browser.
