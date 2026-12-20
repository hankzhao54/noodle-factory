-- =====================================================================
-- 070 · 法定假日不再禁止下单，改为仅提示
--   Public holidays (hu_holidays) and bridge days no longer block ordering:
--   closed_days() now returns only manually entered order_closed_dates.
--   holiday_days() returns the Hungarian public holidays (plus bridge days if on)
--   so order_rules() can expose them as `holidays` for non-blocking notices
--   in the portal and back office.
-- =====================================================================

create or replace function noodle.holiday_days(p_from date, p_to date) returns table(day date, name text)
language sql stable security definer set search_path = noodle, pg_temp as $$
  with s as (select key, value from noodle.settings)
  select distinct on (day) day, name from (
    select h.day, h.name
      from generate_series(extract(year from p_from)::int, extract(year from p_to)::int) y,
           lateral noodle.hu_holidays(y) h
     where coalesce((select value from s where key = 'order_close_hu_holidays'), 'true') = 'true'
    union all
    select x::date, 'Áthelyezett pihenőnap'
      from unnest(string_to_array(replace(coalesce((select value from s where key = 'order_bridge_days'), ''), ' ', ''), ',')) x
     where x ~ '^\d{4}-\d{2}-\d{2}$'
       and coalesce((select value from s where key = 'order_close_bridge_days'), 'false') = 'true'
  ) z
  where day between p_from and p_to
  order by day, name nulls last
$$;

-- Only manually entered order_closed_dates hard-block ordering; holidays never block.
create or replace function noodle.closed_days(p_from date, p_to date) returns table(day date, name text)
language sql stable security definer set search_path = noodle, pg_temp as $$
  with s as (select key, value from noodle.settings)
  select distinct on (day) day, name from (
    select x::date as day, null::text as name
      from unnest(string_to_array(replace(coalesce((select value from s where key = 'order_closed_dates'), ''), ' ', ''), ',')) x
     where x ~ '^\d{4}-\d{2}-\d{2}$'
  ) z
  where day between p_from and p_to
  order by day
$$;

create or replace function noodle.order_rules() returns jsonb
language sql stable security definer set search_path = noodle, pg_temp as $$
  select jsonb_build_object(
    'earliest', noodle.earliest_delivery_date(),
    'cutoff', (select value from noodle.settings where key = 'order_cutoff_time'),
    'lead_days', (select value from noodle.settings where key = 'order_lead_days'),
    'weekdays', (select value from noodle.settings where key = 'order_weekdays'),
    'closed_dates', (select string_agg(day::text, ',' order by day) from noodle.closed_days(current_date, current_date + 400)),
    'closed_list', (select coalesce(jsonb_agg(jsonb_build_object('date', day, 'name', name) order by day), '[]'::jsonb)
                      from noodle.closed_days(current_date, current_date + 400)),
    'holidays', (select coalesce(jsonb_agg(jsonb_build_object('date', day, 'name', name) order by day), '[]'::jsonb)
                   from noodle.holiday_days(current_date - 30, current_date + 400)),
    'my_weekdays', (select to_jsonb(delivery_weekdays) from noodle.customers where id = noodle.my_customer_id()),
    'my_location', noodle.my_location_id(),
    'urgent', case coalesce((select value from noodle.settings where key = 'urgent_orders'), 'all')
                when 'all' then true when 'internal' then noodle.my_role() = 'restaurant' else false end,
    'locations', (select coalesce(jsonb_agg(jsonb_build_object('id', l.id, 'name', l.name, 'address', l.address,
                                     'weekdays', l.delivery_weekdays) order by l.sort, l.name), '[]'::jsonb)
                    from noodle.customer_locations l
                   where l.customer_id = noodle.my_customer_id() and l.active
                     and (noodle.my_location_id() is null or l.id = noodle.my_location_id())))
$$;

revoke execute on function noodle.holiday_days(date, date) from public, anon, authenticated;
revoke execute on function noodle.closed_days(date, date) from public, anon, authenticated;
grant execute on function noodle.order_rules() to authenticated;

notify pgrst, 'reload schema';
