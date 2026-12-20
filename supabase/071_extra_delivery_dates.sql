-- =====================================================================
-- 071 · 额外开放送货日（特殊情况，如圣诞前 2026-12-23）
--   settings.order_extra_dates: comma-separated YYYY-MM-DD dates that are
--   explicitly open for ordering (bypasses weekday & lead-day rules as long
--   as the date is today or later in Europe/Budapest and not manually closed).
-- =====================================================================

insert into noodle.settings (key, value) values
  ('order_extra_dates', '2026-12-23')
on conflict (key) do update set value = excluded.value, updated_at = now();

create or replace function noodle.delivery_date_problem(p_customer uuid, p_date date, p_location uuid default null) returns text
language plpgsql stable security definer set search_path = noodle, pg_temp as $$
declare
  v_dow int := extract(isodow from p_date);
  v_fw text;
  v_cw smallint[];
  v_today date := (now() at time zone 'Europe/Budapest')::date;
  v_extra text := coalesce((select value from noodle.settings where key = 'order_extra_dates'), '');
begin
  if exists (select 1 from noodle.closed_days(p_date, p_date)) then return 'closed'; end if;
  if p_date >= v_today and v_extra <> ''
     and p_date::text = any (string_to_array(replace(v_extra, ' ', ''), ',')) then
    return '';
  end if;
  if p_date < noodle.earliest_delivery_date() then return 'too_late'; end if;
  v_fw := coalesce((select value from noodle.settings where key = 'order_weekdays'), '');
  if v_fw <> '' and not (v_dow::text = any (string_to_array(replace(v_fw, ' ', ''), ','))) then return 'no_delivery_day'; end if;
  select delivery_weekdays into v_cw from noodle.customer_locations where id = p_location;
  if v_cw is null or cardinality(v_cw) = 0 then
    select delivery_weekdays into v_cw from noodle.customers where id = p_customer;
  end if;
  if v_cw is not null and cardinality(v_cw) > 0 and not (v_dow = any (v_cw)) then return 'not_your_day'; end if;
  return '';
end $$;

create or replace function noodle.order_rules() returns jsonb
language sql stable security definer set search_path = noodle, pg_temp as $$
  select jsonb_build_object(
    'today', (now() at time zone 'Europe/Budapest')::date,
    'earliest', noodle.earliest_delivery_date(),
    'cutoff', (select value from noodle.settings where key = 'order_cutoff_time'),
    'lead_days', (select value from noodle.settings where key = 'order_lead_days'),
    'weekdays', (select value from noodle.settings where key = 'order_weekdays'),
    'extra_dates', coalesce((select value from noodle.settings where key = 'order_extra_dates'), ''),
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

revoke execute on function noodle.delivery_date_problem(uuid, date, uuid) from public, anon, authenticated;
grant execute on function noodle.order_rules() to authenticated;

notify pgrst, 'reload schema';
