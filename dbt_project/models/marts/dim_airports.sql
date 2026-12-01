select
    iata,
    airport_name,
    city,
    country,
    latitude,
    longitude,
    is_hub
from {{ ref('stg_airports') }}

