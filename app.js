(function () {
  "use strict";

  const COLORS = {
    navy: "#1F3A5F",
    red: "#B42318",
    text: "#1F2933",
    muted: "#6B7280",
    border: "#E3E6EB",
    track: "#E9ECF0",
  };

  const PRESETS = {
    UAE: ["AUH", "DWC", "DXB", "SHJ"],
    SAU: ["DMM", "JED", "RUH"],
  };

  const state = {
    airports: [],
    routes: [],
    hubs: [],
    closures: {},
    globalGraph: null,
    airportByIata: new Map(),
    hubByCode: new Map(),
    selectedHubs: new Set(),
    selectedAirline: "",
    singleCarrierOnly: false,
    showUnaffected: false,
    compareMode: false,
    sortKey: "status",
    sortAsc: true,
    activeClosure: null,
    map: null,
    routeLayers: [],
    hubMarkerByCode: new Map(),
    highlightLayerGroup: null,
  };

  function escapeHtml(value) {
    return String(value ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function haversineKm(lat1, lon1, lat2, lon2) {
    const toRad = (deg) => (deg * Math.PI) / 180;
    const dPhi = toRad(lat2 - lat1);
    const dLam = toRad(lon2 - lon1);
    const a =
      Math.sin(dPhi / 2) ** 2 +
      Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLam / 2) ** 2;
    return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(a)));
  }

  function getCoords(iata) {
    const airport = state.airportByIata.get(iata);
    if (airport) return { lat: airport.lat, lon: airport.lon, name: airport.name };
    if (state.globalGraph && state.globalGraph.extra_coords[iata]) {
      const [lat, lon, name] = state.globalGraph.extra_coords[iata];
      return { lat, lon, name };
    }
    return null;
  }

  function pathDistanceKm(path) {
    let total = 0;
    for (let i = 0; i < path.length - 1; i += 1) {
      const a = getCoords(path[i]);
      const b = getCoords(path[i + 1]);
      if (!a || !b) return null;
      total += haversineKm(a.lat, a.lon, b.lat, b.lon);
    }
    return total;
  }

  async function fetchJson(path) {
    const response = await fetch(path);
    if (!response.ok) {
      throw new Error(`Failed to load ${path} (${response.status})`);
    }
    return response.json();
  }

  async function loadData() {
    const [airports, routes, hubs, closures, globalGraph] = await Promise.all([
      fetchJson("data/airports.json"),
      fetchJson("data/routes.json"),
      fetchJson("data/hubs.json"),
      fetchJson("data/closures.json"),
      fetchJson("data/global_graph.json"),
    ]);

    state.airports = airports;
    state.routes = routes;
    state.hubs = hubs;
    state.closures = closures;
    state.globalGraph = globalGraph;

    airports.forEach((airport) => state.airportByIata.set(airport.iata, airport));
    hubs.forEach((hub) => state.hubByCode.set(hub.hub, hub));
  }

  function updateAirlineFilter() {
    const select = document.getElementById("airline-filter");
    const counts = new Map();
    const hasClosedHubs = state.selectedHubs.size > 0;

    state.routes.forEach((route) => {
      if (
        hasClosedHubs &&
        !state.selectedHubs.has(route.source) &&
        !state.selectedHubs.has(route.destination)
      ) {
        return;
      }
      (route.airlines || []).forEach((code) => {
        counts.set(code, (counts.get(code) || 0) + 1);
      });
    });

    const sorted = Array.from(counts.entries()).sort(
      (a, b) => b[1] - a[1] || a[0].localeCompare(b[0])
    );

    if (state.selectedAirline && !counts.has(state.selectedAirline)) {
      state.selectedAirline = "";
    }

    select.innerHTML = "";
    const allOpt = document.createElement("option");
    allOpt.value = "";
    allOpt.textContent = hasClosedHubs
      ? `All airlines at closed hubs (${sorted.length})`
      : `All airlines (${sorted.length})`;
    select.appendChild(allOpt);

    sorted.forEach(([code, count]) => {
      const opt = document.createElement("option");
      opt.value = code;
      opt.textContent = `${code} (${count} routes)`;
      select.appendChild(opt);
    });

    select.value = state.selectedAirline;
  }

  function renderHubChecklist() {
    const container = document.getElementById("hub-check-list");
    container.innerHTML = "";

    state.hubs.forEach((hub) => {
      const airport = state.airportByIata.get(hub.hub);
      const city = airport && airport.city ? airport.city : hub.country;
      const isSelected = state.selectedHubs.has(hub.hub);

      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "hub-radio-row is-disrupted";
      btn.setAttribute("role", "checkbox");
      btn.setAttribute("aria-checked", String(isSelected));
      if (isSelected) btn.classList.add("is-selected");

      btn.innerHTML =
        `<span class="hub-check-box" aria-hidden="true"></span>` +
        `<span class="hub-code">${escapeHtml(hub.hub)}</span>` +
        `<span class="hub-city">${escapeHtml(city)}</span>`;

      btn.addEventListener("click", () => {
        if (state.selectedHubs.has(hub.hub)) {
          state.selectedHubs.delete(hub.hub);
        } else {
          state.selectedHubs.add(hub.hub);
        }
        updateDashboard();
      });

      btn.addEventListener("keydown", (event) => {
        if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
        event.preventDefault();
        const rows = Array.from(container.querySelectorAll(".hub-radio-row"));
        const idx = rows.indexOf(btn);
        if (idx === -1) return;
        const delta = event.key === "ArrowDown" ? 1 : -1;
        rows[(idx + delta + rows.length) % rows.length].focus();
      });

      container.appendChild(btn);
    });

    const clearBtn = document.getElementById("clear-hubs-btn");
    clearBtn.disabled = state.selectedHubs.size === 0;
  }

  function bfsDistances(sources, blockedSet) {
    const adj = state.globalGraph.adj;
    const dist = new Map();
    const parent = new Map();
    const queue = [];

    sources.forEach((src) => {
      if (!blockedSet.has(src) && adj[src]) {
        dist.set(src, 0);
        parent.set(src, null);
        queue.push(src);
      }
    });

    let head = 0;
    while (head < queue.length) {
      const curr = queue[head];
      head += 1;
      const nextDist = dist.get(curr) + 1;
      const neighbors = adj[curr] || [];
      for (let i = 0; i < neighbors.length; i += 1) {
        const nbr = neighbors[i];
        if (blockedSet.has(nbr) || dist.has(nbr)) continue;
        dist.set(nbr, nextDist);
        parent.set(nbr, curr);
        queue.push(nbr);
      }
    }
    return { dist, parent };
  }

  function reconstructPath(parentMap, target) {
    const path = [];
    let curr = target;
    while (curr !== null && curr !== undefined) {
      path.push(curr);
      curr = parentMap.get(curr);
    }
    path.reverse();
    return path;
  }

  function simulateMultiClosure(closedHubSet) {
    const adj = state.globalGraph.adj;
    const allHubs = state.hubs.map((h) => h.hub);
    const remainingHubs = allHubs.filter((h) => !closedHubSet.has(h));
    const afterBfs = bfsDistances(remainingHubs, closedHubSet);

    // Precompute remaining hub degrees for tie-breaking.
    const remDegree = new Map();
    remainingHubs.forEach((h) => {
      const deg = (adj[h] || []).filter((n) => !closedHubSet.has(n)).length;
      remDegree.set(h, deg);
    });

    const orderedRemaining = [...remainingHubs].sort(
      (a, b) => (remDegree.get(b) || 0) - (remDegree.get(a) || 0) || a.localeCompare(b)
    );
    const perHubBfs = new Map();
    orderedRemaining.forEach((h) => {
      perHubBfs.set(h, bfsDistances([h], closedHubSet));
    });

    const unreachable = [];
    const extraStops = [];
    const unaffected = [];
    const affected = [];
    const reroutesByHub = new Map();

    const targetAirports = state.airports.filter((a) => !a.is_hub);
    const routeAirlinesMap = new Map();
    state.routes.forEach((r) => {
      routeAirlinesMap.set(`${r.source}|${r.destination}`, r.airlines || []);
      routeAirlinesMap.set(`${r.destination}|${r.source}`, r.airlines || []);
    });

    targetAirports.forEach((airport) => {
      const dest = airport.iata;
      const afterHop = afterBfs.dist.get(dest);
      const originalHubs = Array.from(closedHubSet)
        .filter((h) => (adj[h] || []).includes(dest))
        .sort();
      const lostSet = new Set();
      originalHubs.forEach((h) => {
        (routeAirlinesMap.get(`${h}|${dest}`) || []).forEach((code) => lostSet.add(code));
      });
      const lostAirlines = Array.from(lostSet).sort();

      if (afterHop === undefined) {
        const rec = {
          iata: dest,
          name: airport.name,
          country: airport.country,
          stops_before: 0,
          stops_after: null,
          added_stops: null,
          original_hubs: originalHubs,
          detour_path: null,
          lost_airlines: lostAirlines,
          detour_airlines: null,
          extra_km: null,
          extra_pct: null,
          status: "unreachable",
        };
        unreachable.push(rec);
        affected.push(rec);
        return;
      }

      const stopsAfter = Math.max(0, afterHop - 1);
      if (stopsAfter > 0) {
        let chosenHub = null;
        let detourPath = null;
        for (let i = 0; i < orderedRemaining.length; i += 1) {
          const remHub = orderedRemaining[i];
          const bfs = perHubBfs.get(remHub);
          if (bfs.dist.get(dest) === afterHop) {
            chosenHub = remHub;
            detourPath = reconstructPath(bfs.parent, dest);
            break;
          }
        }

        if (chosenHub) {
          reroutesByHub.set(chosenHub, (reroutesByHub.get(chosenHub) || 0) + 1);
        }

        let extraKm = null;
        let extraPct = null;
        if (detourPath) {
          const detourKm = pathDistanceKm(detourPath);
          const closedDirectHubs = Array.from(closedHubSet).filter((h) =>
            (adj[h] || []).includes(dest)
          );
          if (detourKm !== null && closedDirectHubs.length > 0) {
            const directKm = Math.min(
              ...closedDirectHubs.map((h) => pathDistanceKm([h, dest]) || Infinity)
            );
            if (Number.isFinite(directKm) && directKm > 0) {
              const delta = Math.max(0, detourKm - directKm);
              extraKm = Math.round(delta);
              extraPct = Math.round((delta / directKm) * 1000) / 10;
            }
          }
        }

        const rec = {
          iata: dest,
          name: airport.name,
          country: airport.country,
          stops_before: 0,
          stops_after: stopsAfter,
          added_stops: stopsAfter,
          original_hubs: originalHubs,
          detour_path: detourPath,
          lost_airlines: lostAirlines,
          detour_airlines: null,
          extra_km: extraKm,
          extra_pct: extraPct,
          status: "extra_stops",
        };
        extraStops.push(rec);
        affected.push(rec);
      } else if (lostAirlines.length > 0) {
        let chosenBackup = null;
        for (let i = 0; i < orderedRemaining.length; i += 1) {
          const remHub = orderedRemaining[i];
          if ((adj[remHub] || []).includes(dest)) {
            chosenBackup = remHub;
            break;
          }
        }
        if (chosenBackup) {
          const backupAirlines = routeAirlinesMap.get(`${chosenBackup}|${dest}`) || [];
          unaffected.push({
            iata: dest,
            name: airport.name,
            country: airport.country,
            stops_before: 0,
            stops_after: 0,
            added_stops: 0,
            original_hubs: originalHubs,
            detour_path: [chosenBackup, dest],
            lost_airlines: lostAirlines,
            detour_airlines: [backupAirlines],
            extra_km: 0,
            extra_pct: 0.0,
            status: "direct_backup",
          });
        }
      } else if (lostAirlines.length > 0) {
        let chosenBackup = null;
        for (let i = 0; i < orderedRemaining.length; i += 1) {
          const remHub = orderedRemaining[i];
          if ((adj[remHub] || []).includes(dest)) {
            chosenBackup = remHub;
            break;
          }
        }
        if (chosenBackup) {
          const backupAirlines = routeAirlinesMap.get(`${chosenBackup}|${dest}`) || [];
          unaffected.push({
            iata: dest,
            name: airport.name,
            country: airport.country,
            stops_before: 0,
            stops_after: 0,
            added_stops: 0,
            detour_path: [chosenBackup, dest],
            lost_airlines: lostAirlines,
            detour_airlines: [backupAirlines],
            extra_km: 0,
            extra_pct: 0.0,
            status: "direct_backup",
          });
        }
      }
    });

    const avgAddedStops =
      extraStops.length > 0
        ? Math.round(
            (extraStops.reduce((acc, r) => acc + r.added_stops, 0) / extraStops.length) * 100
          ) / 100
        : 0;

    const kmRows = extraStops.filter((r) => r.extra_km !== null);
    const avgExtraKm =
      kmRows.length > 0
        ? Math.round(kmRows.reduce((acc, r) => acc + r.extra_km, 0) / kmRows.length)
        : 0;

    let topRerouteHub = null;
    let topRerouteCount = 0;
    reroutesByHub.forEach((count, hub) => {
      if (count > topRerouteCount) {
        topRerouteCount = count;
        topRerouteHub = hub;
      }
    });

    return {
      hub: Array.from(closedHubSet).sort().join("+"),
      summary: {
        unreachable_count: unreachable.length,
        extra_stops_count: extraStops.length,
        unaffected_count: unaffected.length,
        affected_count: affected.length,
        avg_added_stops: avgAddedStops,
        avg_extra_km: avgExtraKm,
        top_reroute_hub: topRerouteHub,
        top_reroute_count: topRerouteCount,
      },
      affected_destinations: affected,
      unaffected_destinations: unaffected,
    };
  }

  function computeActiveClosure() {
    const count = state.selectedHubs.size;
    if (count === 0) return null;
    if (count === 1) {
      const [onlyHub] = Array.from(state.selectedHubs);
      return state.closures[onlyHub] || null;
    }
    return simulateMultiClosure(state.selectedHubs);
  }

  function initMap() {
    const map = L.map("map", {
      center: [25.2, 50.5],
      zoom: 4,
      minZoom: 2,
      maxZoom: 10,
      zoomControl: true,
    });

    L.tileLayer(
      "https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Base/MapServer/tile/{z}/{y}/{x}",
      {
        attribution: "Tiles &copy; Esri &mdash; Esri, DeLorme, NAVTEQ",
        maxZoom: 16,
      }
    ).addTo(map);

    state.routes.forEach((route) => {
      const src = state.airportByIata.get(route.source);
      const dst = state.airportByIata.get(route.destination);
      if (!src || !dst) return;

      const line = L.polyline(
        [
          [src.lat, src.lon],
          [dst.lat, dst.lon],
        ],
        {
          color: COLORS.navy,
          weight: 1,
          opacity: 0.16,
          interactive: false,
        }
      ).addTo(map);

      state.routeLayers.push({
        source: route.source,
        destination: route.destination,
        weight: route.weight || 1,
        airlines: route.airlines || [],
        layer: line,
      });
    });

    state.hubs.forEach((hub) => {
      const airport = state.airportByIata.get(hub.hub);
      if (!airport) return;

      const radius = Math.max(5, Math.min(15, 4 + Math.sqrt(hub.destinations_served) * 0.75));
      const marker = L.circleMarker([airport.lat, airport.lon], {
        radius,
        color: COLORS.navy,
        weight: 1.5,
        fillColor: COLORS.navy,
        fillOpacity: 0.85,
      }).addTo(map);

      const city = airport.city || hub.country || "";
      const centrality = Number(hub.betweenness_centrality || 0).toFixed(4);
      marker.bindTooltip(
        `<strong>${escapeHtml(hub.hub)}</strong> · ${escapeHtml(city)}<br>` +
          `${escapeHtml(hub.destinations_served)} destinations · ${centrality} centrality<br>` +
          `${escapeHtml(hub.single_carrier_routes ?? 0)} single-carrier routes`,
        { direction: "top", offset: [0, -4] }
      );

      marker.on("click", () => {
        if (state.selectedHubs.has(hub.hub)) {
          state.selectedHubs.delete(hub.hub);
        } else {
          state.selectedHubs.add(hub.hub);
        }
        updateDashboard();
      });

      state.hubMarkerByCode.set(hub.hub, marker);
    });

    state.highlightLayerGroup = L.layerGroup().addTo(map);
    state.map = map;
  }

  function updateMap() {
    const closedSet = state.selectedHubs;
    const statusEl = document.getElementById("map-status");

    const filterParts = [];
    if (state.selectedAirline) filterParts.push(`Airline: ${state.selectedAirline}`);
    if (state.singleCarrierOnly) filterParts.push("Single-carrier only");

    if (closedSet.size > 0) {
      const list = Array.from(closedSet).sort().join(", ");
      const prefix = `Simulated closure: ${list}`;
      statusEl.textContent = filterParts.length ? `${prefix} · ${filterParts.join(" · ")}` : prefix;
    } else {
      const prefix = `Baseline: all ${state.hubs.length} hubs operational`;
      statusEl.textContent = filterParts.length ? `${prefix} · ${filterParts.join(" · ")}` : prefix;
    }

    state.routeLayers.forEach((item) => {
      const matchesAirline =
        !state.selectedAirline || item.airlines.includes(state.selectedAirline);
      const matchesFragility = !state.singleCarrierOnly || item.weight === 1;
      const visible = matchesAirline && matchesFragility;

      if (!visible) {
        item.layer.setStyle({ opacity: 0, weight: 0 });
        return;
      }

      const touchesClosed =
        closedSet.has(item.source) || closedSet.has(item.destination);

      if (touchesClosed) {
        item.layer.setStyle({
          color: COLORS.red,
          weight: 1.5,
          opacity: 0.55,
        });
        item.layer.bringToFront();
      } else {
        item.layer.setStyle({
          color: COLORS.navy,
          weight: 1,
          opacity: state.selectedAirline || state.singleCarrierOnly ? 0.45 : 0.16,
        });
      }
    });

    const topRerouteHub =
      state.activeClosure && state.activeClosure.summary
        ? state.activeClosure.summary.top_reroute_hub
        : null;
    const isFilteredOrClosed =
      closedSet.size > 0 || Boolean(state.selectedAirline) || state.singleCarrierOnly;

    state.hubMarkerByCode.forEach((marker, code) => {
      if (closedSet.has(code)) {
        marker.setStyle({
          color: COLORS.red,
          weight: 2.5,
          opacity: 1,
          fillColor: "#FFFFFF",
          fillOpacity: 0,
        });
        marker.bringToFront();
      } else if (!isFilteredOrClosed || code === topRerouteHub) {
        marker.setStyle({
          color: COLORS.navy,
          weight: 1.5,
          opacity: 1,
          fillColor: COLORS.navy,
          fillOpacity: 0.85,
        });
        if (code === topRerouteHub) marker.bringToFront();
      } else {
        marker.setStyle({
          color: COLORS.navy,
          weight: 1,
          opacity: 0.3,
          fillColor: COLORS.navy,
          fillOpacity: 0.15,
        });
      }
    });
  }

  function filterRowsByRouteControls(list) {
    return list.filter((row) => {
      const lost = Array.isArray(row.lost_airlines) ? row.lost_airlines : [];
      if (state.selectedAirline && !lost.includes(state.selectedAirline)) {
        return false;
      }
      if (state.singleCarrierOnly && lost.length !== 1) {
        return false;
      }
      return true;
    });
  }

  function getFilteredAffectedRows() {
    if (!state.activeClosure) return [];
    return filterRowsByRouteControls(state.activeClosure.affected_destinations || []);
  }

  function getTableRows() {
    if (!state.activeClosure) return [];
    const base = state.activeClosure.affected_destinations || [];
    const combined = state.showUnaffected
      ? [...base, ...(state.activeClosure.unaffected_destinations || [])]
      : base;
    return filterRowsByRouteControls(combined);
  }

  function updateKpis() {
    const unreachableEl = document.getElementById("kpi-unreachable");
    const seatsEl = document.getElementById("kpi-seats");
    const extraStopsEl = document.getElementById("kpi-extra-stops");
    const avgStopsEl = document.getElementById("kpi-avg-stops");
    const avgKmEl = document.getElementById("kpi-avg-km");
    const topHubEl = document.getElementById("kpi-top-hub");
    const loadEl = document.getElementById("kpi-load");

    if (!state.activeClosure) {
      unreachableEl.textContent = "0";
      unreachableEl.classList.remove("is-disrupted");
      seatsEl.textContent = "0 est. seats/wave";
      extraStopsEl.textContent = "0";
      avgStopsEl.textContent = "0.00";
      avgKmEl.textContent = "0 km avg detour";
      topHubEl.textContent = "—";
      loadEl.textContent = "No reroute load";
      return;
    }

    const isFiltered = Boolean(state.selectedAirline || state.singleCarrierOnly);
    if (!isFiltered) {
      const summary = state.activeClosure.summary;
      unreachableEl.textContent = String(summary.unreachable_count);
      unreachableEl.classList.toggle("is-disrupted", summary.unreachable_count > 0);
      seatsEl.textContent = summary.est_seats_disrupted
        ? `${Number(summary.est_seats_disrupted).toLocaleString()} est. seats/wave`
        : `${summary.routes_removed_count || 0} routes severed`;
      extraStopsEl.textContent = String(summary.extra_stops_count);
      avgStopsEl.textContent = Number(summary.avg_added_stops || 0).toFixed(2);
      avgKmEl.textContent = `${Number(summary.avg_extra_km || 0).toLocaleString()} km avg detour`;
      topHubEl.textContent = summary.top_reroute_hub || "—";
      loadEl.textContent =
        summary.top_reroute_hub && summary.top_reroute_count
          ? `+${summary.top_reroute_count} detours (+${summary.top_reroute_load_pct || 0}% load)`
          : "No reroute load";
      return;
    }

    const rows = getFilteredAffectedRows();
    const unreachableCount = rows.filter((r) => r.status === "unreachable").length;
    const extraRows = rows.filter((r) => r.status === "extra_stops");
    const avgAddedStops =
      extraRows.length > 0
        ? extraRows.reduce((acc, r) => acc + (r.added_stops || 0), 0) / extraRows.length
        : 0;
    const kmRows = extraRows.filter((r) => r.extra_km !== null && r.extra_km !== undefined);
    const avgExtraKm =
      kmRows.length > 0
        ? Math.round(kmRows.reduce((acc, r) => acc + r.extra_km, 0) / kmRows.length)
        : 0;

    const hubCounts = new Map();
    extraRows.forEach((r) => {
      if (Array.isArray(r.detour_path) && r.detour_path.length > 0) {
        const hub = r.detour_path[0];
        hubCounts.set(hub, (hubCounts.get(hub) || 0) + 1);
      }
    });
    let topHub = "—";
    let topCount = 0;
    hubCounts.forEach((count, hub) => {
      if (count > topCount) {
        topCount = count;
        topHub = hub;
      }
    });

    unreachableEl.textContent = String(unreachableCount);
    unreachableEl.classList.toggle("is-disrupted", unreachableCount > 0);
    seatsEl.textContent = `${rows.length} filtered destinations`;
    extraStopsEl.textContent = String(extraRows.length);
    avgStopsEl.textContent = avgAddedStops.toFixed(2);
    avgKmEl.textContent = `${avgExtraKm.toLocaleString()} km avg detour`;
    topHubEl.textContent = topHub;
    loadEl.textContent = topCount > 0 ? `+${topCount} filtered detours` : "No reroute load";
  }

  function highlightRowOnMap(row) {
    if (!state.highlightLayerGroup) return;
    state.highlightLayerGroup.clearLayers();
    if (!row) return;

    const destCoords = getCoords(row.iata);
    if (!destCoords) return;

    const color = row.status === "unreachable" ? COLORS.red : COLORS.navy;

    if (Array.isArray(row.original_hubs)) {
      row.original_hubs.forEach((hubCode) => {
        const hc = getCoords(hubCode);
        if (!hc) return;
        L.polyline(
          [
            [hc.lat, hc.lon],
            [destCoords.lat, destCoords.lon],
          ],
          {
            color: COLORS.red,
            weight: 2,
            opacity: 0.75,
            dashArray: "3 4",
          }
        ).addTo(state.highlightLayerGroup);
      });
    }

    if (Array.isArray(row.detour_path) && row.detour_path.length >= 2) {
      const latlngs = [];
      row.detour_path.forEach((code) => {
        const c = getCoords(code);
        if (c) latlngs.push([c.lat, c.lon]);
      });

      if (latlngs.length >= 2) {
        L.polyline(latlngs, {
          color: COLORS.navy,
          weight: 2,
          opacity: 0.9,
          dashArray: "5 4",
        }).addTo(state.highlightLayerGroup);
      }

      row.detour_path.slice(1, -1).forEach((stopCode) => {
        const sc = getCoords(stopCode);
        if (!sc) return;
        L.circleMarker([sc.lat, sc.lon], {
          radius: 5,
          color: COLORS.navy,
          weight: 2,
          fillColor: "#FFFFFF",
          fillOpacity: 1,
        })
          .bindTooltip(`Stopover: ${escapeHtml(stopCode)}`, { direction: "top" })
          .addTo(state.highlightLayerGroup);
      });
    }

    const destMarker = L.circleMarker([destCoords.lat, destCoords.lon], {
      radius: 7,
      color,
      weight: 2,
      fillColor: color,
      fillOpacity: 0.25,
    }).addTo(state.highlightLayerGroup);

    const pathLabel = row.detour_path ? `<br>${escapeHtml(row.detour_path.join(" → "))}` : "";
    const lostLabel =
      Array.isArray(row.lost_airlines) && row.lost_airlines.length
        ? `<br>Lost: ${escapeHtml(row.lost_airlines.join(", "))}`
        : "";
    destMarker
      .bindTooltip(
        `<strong>${escapeHtml(row.iata)}</strong> · ${escapeHtml(row.name)}${pathLabel}${lostLabel}`,
        { direction: "top", offset: [0, -6] }
      )
      .openTooltip();
  }

  function renderHubChart() {
    const container = document.getElementById("hub-chart");
    const headingEl = document.getElementById("chart-heading");
    const subtitleEl = document.getElementById("chart-subtitle");

    let rows;
    let maxVal;
    let ariaLabel;

    if (state.compareMode) {
      headingEl.textContent = "Closure impact comparison";
      subtitleEl.textContent = "Total destinations cut off or needing extra stops";
      ariaLabel = "Closure impact comparison across all 11 Gulf hubs";
      rows = state.hubs
        .map((hub) => {
          const closure = state.closures[hub.hub];
          const val = closure && closure.summary ? Number(closure.summary.affected_count) : 0;
          return { hub: hub.hub, val, label: String(val) };
        })
        .sort((a, b) => b.val - a.val || a.hub.localeCompare(b.hub));
      maxVal = Math.max(1, ...rows.map((r) => r.val));
    } else {
      headingEl.textContent = "Hub ranking (betweenness centrality)";
      subtitleEl.textContent = "Normalized shortest-path share";
      ariaLabel = "Hub betweenness centrality ranking";
      rows = [...state.hubs]
        .sort((a, b) => b.betweenness_centrality - a.betweenness_centrality)
        .map((hub) => {
          const val = Number(hub.betweenness_centrality) || 0;
          return { hub: hub.hub, val, label: val.toFixed(4) };
        });
      maxVal = Math.max(0.01, ...rows.map((r) => r.val));
    }

    const width = 460;
    const rowHeight = 24;
    const padTop = 6;
    const padBottom = 6;
    const labelX = 48;
    const barStartX = 56;
    const valueWidth = 52;
    const barMaxWidth = width - barStartX - valueWidth - 8;
    const height = padTop + rows.length * rowHeight + padBottom;

    const rowsSvg = rows
      .map((item, idx) => {
        const y = padTop + idx * rowHeight;
        const barW = item.val > 0 ? Math.max(2, (item.val / maxVal) * barMaxWidth) : 0;
        const isClosed = state.selectedHubs.has(item.hub);
        const barColor = isClosed ? COLORS.red : COLORS.navy;
        const textColor = isClosed ? COLORS.red : COLORS.text;

        return (
          `<g>` +
          `<text x="${labelX}" y="${y + 15}" text-anchor="end" font-size="11" font-weight="600" fill="${textColor}">${escapeHtml(item.hub)}</text>` +
          `<rect x="${barStartX}" y="${y + 5}" width="${barMaxWidth}" height="12" rx="2" fill="${COLORS.track}" />` +
          `<rect class="chart-bar" x="${barStartX}" y="${y + 5}" width="${barW.toFixed(1)}" height="12" rx="2" fill="${barColor}" />` +
          `<text x="${width - 4}" y="${y + 15}" text-anchor="end" font-size="11" fill="${COLORS.muted}" style="font-variant-numeric: tabular-nums;">${escapeHtml(item.label)}</text>` +
          `</g>`
        );
      })
      .join("");

    container.innerHTML =
      `<svg class="chart-svg" viewBox="0 0 ${width} ${height}" role="img" aria-label="${escapeHtml(ariaLabel)}">` +
      rowsSvg +
      `</svg>`;
  }

  function compareRows(a, b) {
    const key = state.sortKey;
    const dir = state.sortAsc ? 1 : -1;

    if (key === "stops_before" || key === "stops_after" || key === "extra_km") {
      const va = a[key] === null || a[key] === undefined ? Number.MAX_SAFE_INTEGER : Number(a[key]);
      const vb = b[key] === null || b[key] === undefined ? Number.MAX_SAFE_INTEGER : Number(b[key]);
      return (va - vb) * dir;
    }

    const sa = String(a[key] ?? "").toLowerCase();
    const sb = String(b[key] ?? "").toLowerCase();
    if (sa < sb) return -1 * dir;
    if (sa > sb) return 1 * dir;
    return a.iata.localeCompare(b.iata);
  }

  function formatCarrierSummary(list) {
    if (!Array.isArray(list) || list.length === 0) return "—";
    if (list.length <= 3) return list.join(", ");
    return `${list.slice(0, 3).join(", ")} +${list.length - 3}`;
  }

  function renderAffectedTable() {
    const tbody = document.getElementById("affected-tbody");
    const countEl = document.getElementById("table-count");
    const exportBtn = document.getElementById("export-csv-btn");
    highlightRowOnMap(null);

    if (!state.activeClosure) {
      countEl.textContent = "0 affected";
      exportBtn.disabled = true;
      tbody.innerHTML =
        `<tr><td colspan="10" class="empty-cell">` +
        `Select one or more hubs on the left to inspect affected destinations.` +
        `</td></tr>`;
      return;
    }

    const rows = getTableRows();
    const totalAffected = (state.activeClosure.affected_destinations || []).length;
    const totalUnaffected = (state.activeClosure.unaffected_destinations || []).length;
    const totalPool = state.showUnaffected ? totalAffected + totalUnaffected : totalAffected;
    const isFiltered = Boolean(state.selectedAirline || state.singleCarrierOnly);
    const labelSuffix = state.showUnaffected ? "shown (incl. 0-stop)" : "affected";
    countEl.textContent = isFiltered
      ? `${rows.length} of ${totalPool} ${labelSuffix}`
      : `${rows.length} ${labelSuffix}`;
    exportBtn.disabled = rows.length === 0;

    if (rows.length === 0) {
      const msg = isFiltered
        ? "No affected destinations match the active route filters."
        : "No destinations become unreachable or require extra stops for this closure.";
      tbody.innerHTML =
        `<tr><td colspan="10" class="empty-cell">${msg}</td></tr>`;
      return;
    }

    rows.sort(compareRows);
    const rowByIata = new Map(rows.map((r) => [r.iata, r]));

    tbody.innerHTML = rows
      .map((row) => {
        const isUnreachable = row.status === "unreachable";
        const afterText = row.stops_after === null ? "—" : String(row.stops_after);
        const originalText =
          Array.isArray(row.original_hubs) && row.original_hubs.length
            ? `${row.original_hubs.join("/")} → ${row.iata}`
            : "—";
        const detourText = Array.isArray(row.detour_path) ? row.detour_path.join(" → ") : "—";
        const lostText = formatCarrierSummary(row.lost_airlines);
        const viaText = Array.isArray(row.detour_airlines)
          ? row.detour_airlines.map((leg) => formatCarrierSummary(leg)).join(" / ")
          : "";
        const fullCarriersTitle = [
          Array.isArray(row.lost_airlines) && row.lost_airlines.length
            ? `Lost: ${row.lost_airlines.join(", ")}`
            : "",
          Array.isArray(row.detour_airlines) && row.detour_airlines.length
            ? `Detour: ${row.detour_airlines.map((l) => l.join(", ")).join(" / ")}`
            : "",
        ]
          .filter(Boolean)
          .join(" | ");
        const kmText =
          row.status === "direct_backup"
            ? "0 km"
            : row.extra_km !== null && row.extra_km !== undefined
              ? `+${Number(row.extra_km).toLocaleString()} km (${row.extra_pct}%)`
              : "—";
        const statusLabel = isUnreachable
          ? "Cut off"
          : row.status === "direct_backup"
            ? "0 stops"
            : `+${row.added_stops} stop`;
        const tagClass = isUnreachable ? "status-tag is-unreachable" : "status-tag";

        return (
          `<tr class="is-interactive" tabindex="0" data-iata="${escapeHtml(row.iata)}">` +
          `<td><strong>${escapeHtml(row.iata)}</strong></td>` +
          `<td>${escapeHtml(row.name)}</td>` +
          `<td>${escapeHtml(row.country)}</td>` +
          `<td class="num">${escapeHtml(row.stops_before)}</td>` +
          `<td class="num">${escapeHtml(afterText)}</td>` +
          `<td class="detour-cell">${escapeHtml(originalText)}</td>` +
          `<td class="detour-cell">${escapeHtml(detourText)}</td>` +
          `<td class="carriers-cell" title="${escapeHtml(fullCarriersTitle)}">` +
            `<div class="carriers-lost">Lost: ${escapeHtml(lostText)}</div>` +
            (viaText ? `<div class="carriers-via">Via: ${escapeHtml(viaText)}</div>` : "") +
          `</td>` +
          `<td class="num">${escapeHtml(kmText)}</td>` +
          `<td><span class="${tagClass}">${escapeHtml(statusLabel)}</span></td>` +
          `</tr>`
        );
      })
      .join("");

    tbody.querySelectorAll("tr.is-interactive").forEach((tr) => {
      const row = rowByIata.get(tr.getAttribute("data-iata"));
      tr.addEventListener("mouseenter", () => highlightRowOnMap(row));
      tr.addEventListener("mouseleave", () => highlightRowOnMap(null));
      tr.addEventListener("focusin", () => highlightRowOnMap(row));
      tr.addEventListener("focusout", () => highlightRowOnMap(null));
    });
  }

  function exportAffectedCsv() {
    const filteredRows = getTableRows();
    if (!state.activeClosure || !filteredRows.length) return;
    const rows = [...filteredRows].sort(compareRows);
    const headers = [
      "iata",
      "name",
      "country",
      "stops_before",
      "stops_after",
      "original_route",
      "detour_path",
      "lost_airlines",
      "detour_airlines",
      "extra_km",
      "extra_pct",
      "status",
    ];
    const escapeCsv = (val) => {
      const str = String(val ?? "");
      return /[",\n]/.test(str) ? `"${str.replace(/"/g, '""')}"` : str;
    };

    const lines = [
      headers.join(","),
      ...rows.map((r) =>
        [
          r.iata,
          r.name,
          r.country,
          r.stops_before,
          r.stops_after ?? "",
          Array.isArray(r.original_hubs) && r.original_hubs.length
            ? `${r.original_hubs.join("/")} -> ${r.iata}`
            : "",
          Array.isArray(r.detour_path) ? r.detour_path.join(" -> ") : "",
          Array.isArray(r.lost_airlines) ? r.lost_airlines.join(" ") : "",
          Array.isArray(r.detour_airlines)
            ? r.detour_airlines.map((l) => l.join(" ")).join(" / ")
            : "",
          r.extra_km ?? "",
          r.extra_pct ?? "",
          r.status,
        ]
          .map(escapeCsv)
          .join(",")
      ),
    ];

    const blob = new Blob([lines.join("\n")], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `gulf-closure-${state.activeClosure.hub}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  }

  function bindControls() {
    document.querySelectorAll(".sort-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const key = btn.getAttribute("data-sort");
        if (!key) return;
        if (state.sortKey === key) {
          state.sortAsc = !state.sortAsc;
        } else {
          state.sortKey = key;
          state.sortAsc = true;
        }
        renderAffectedTable();
      });
    });

    const toggleBtn = document.getElementById("compare-toggle");
    toggleBtn.addEventListener("click", () => {
      state.compareMode = !state.compareMode;
      toggleBtn.setAttribute("aria-pressed", String(state.compareMode));
      renderHubChart();
    });

    document.getElementById("clear-hubs-btn").addEventListener("click", () => {
      state.selectedHubs.clear();
      updateDashboard();
    });

    document.querySelectorAll("[data-preset]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const codes = PRESETS[btn.getAttribute("data-preset")] || [];
        state.selectedHubs = new Set(codes);
        updateDashboard();
      });
    });

    document.getElementById("export-csv-btn").addEventListener("click", exportAffectedCsv);

    const showUnaffectedBtn = document.getElementById("show-unaffected-toggle");
    showUnaffectedBtn.addEventListener("click", () => {
      state.showUnaffected = !state.showUnaffected;
      showUnaffectedBtn.setAttribute("aria-pressed", String(state.showUnaffected));
      renderAffectedTable();
    });

    const airlineSelect = document.getElementById("airline-filter");
    airlineSelect.addEventListener("change", () => {
      state.selectedAirline = airlineSelect.value;
      updateMap();
      updateKpis();
      renderAffectedTable();
    });

    const singleCheck = document.getElementById("single-carrier-only");
    singleCheck.addEventListener("change", () => {
      state.singleCarrierOnly = singleCheck.checked;
      updateMap();
      updateKpis();
      renderAffectedTable();
    });
  }

  function updateDashboard() {
    state.activeClosure = computeActiveClosure();
    renderHubChecklist();
    updateAirlineFilter();
    updateMap();
    updateKpis();
    renderHubChart();
    renderAffectedTable();
  }

  async function init() {
    bindControls();
    try {
      await loadData();
      initMap();
      updateDashboard();
    } catch (err) {
      console.error("Initialization error:", err);
      const mapEl = document.getElementById("map");
      if (mapEl) {
        mapEl.innerHTML = `<div class="empty-cell">Unable to load network data.</div>`;
      }
    }
  }

  document.addEventListener("DOMContentLoaded", init);
})();
