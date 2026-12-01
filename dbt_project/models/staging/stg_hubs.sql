select
    upper(trim(hub)) as hub_iata,
    trim(name) as hub_name,
    trim(country) as country,
    cast(destinations_served as integer) as destinations_served,
    cast(betweenness_centrality as double) as betweenness_centrality,
    cast(airlines as integer) as airline_count,
    cast(countries_connected as integer) as countries_connected,
    cast(single_carrier_routes as integer) as single_carrier_routes
from read_json_auto('../web/data/hubs.json')

