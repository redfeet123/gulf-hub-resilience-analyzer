with exploded as (
    select
        source_iata,
        destination_iata,
        is_single_carrier,
        unnest(airlines) as airline_code
    from {{ ref('fct_routes') }}
)
select
    airline_code,
    count(*) as corridor_count,
    sum(case when is_single_carrier then 1 else 0 end) as sole_carrier_corridors
from exploded
group by airline_code
order by corridor_count desc, airline_code asc

