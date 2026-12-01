select
    r.source_iata,
    r.destination_iata,
    src.country as source_country,
    dst.country as destination_country,
    r.carrier_count,
    (r.carrier_count = 1) as is_single_carrier,
    r.airlines
from {{ ref('stg_routes') }} r
inner join {{ ref('dim_airports') }} src
    on r.source_iata = src.iata
inner join {{ ref('dim_airports') }} dst
    on r.destination_iata = dst.iata

