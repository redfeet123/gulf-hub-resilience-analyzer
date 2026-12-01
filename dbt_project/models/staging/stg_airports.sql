select
    upper(trim(iata)) as iata,
    trim(name) as airport_name,
    coalesce(nullif(trim(city), ''), 'Unknown') as city,
    coalesce(nullif(trim(country), ''), 'Unknown') as country,
    cast(lat as double) as latitude,
    cast(lon as double) as longitude,
    cast(is_hub as boolean) as is_hub
from read_json_auto('../web/data/airports.json')

