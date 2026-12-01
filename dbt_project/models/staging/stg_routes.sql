select
    upper(trim(source)) as source_iata,
    upper(trim(destination)) as destination_iata,
    cast(weight as integer) as carrier_count,
    airlines
from read_json_auto('../web/data/routes.json')

