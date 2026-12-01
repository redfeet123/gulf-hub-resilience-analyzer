select
    h.hub_iata,
    h.hub_name,
    a.city,
    h.country,
    h.destinations_served,
    h.betweenness_centrality,
    h.airline_count,
    h.countries_connected,
    h.single_carrier_routes,
    round(
        case
            when h.destinations_served > 0
            then (h.single_carrier_routes * 100.0) / h.destinations_served
            else 0.0
        end,
        1
    ) as single_carrier_pct
from {{ ref('stg_hubs') }} h
left join {{ ref('dim_airports') }} a
    on h.hub_iata = a.iata

