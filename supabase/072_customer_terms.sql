-- 072: per-customer ordering terms
--   customers.order_lead_hours   : order at least N hours before the delivery day's cutoff time (overrides order_lead_days)
--   customers.pickup_weekdays    : on these weekdays the customer collects the order himself
--   customers.extra_delivery_fee : charged per order delivered outside the regular delivery days
--                                   (or delivered on a pickup day)
--   customer_prices.min_qty      : this customer's minimum per order line (overrides the product minimum)
--   orders.pickup / delivery_fee : set when the order is created, can be changed by staff
-- A customer's own delivery weekdays now replace the factory-wide order weekdays for that customer.
alter table noodle.customers
  add column if not exists order_lead_hours int,
  add column if not exists pickup_weekdays smallint[],
  add column if not exists extra_delivery_fee numeric(10,2);
alter table noodle.customer_prices add column if not exists min_qty numeric(12,3);
alter table noodle.orders
  add column if not exists pickup boolean,
  add column if not exists delivery_fee numeric(10,2) not null default 0;

-- pickup / delivery fee on new orders
create or replace function noodle.orders_delivery_terms() returns trigger
language plpgsql security definer set search_path = noodle, pg_temp as $$
declare c noodle.customers; v_dow smallint := extract(isodow from new.delivery_date);
        v_regular smallint[];
begin
  select * into c from noodle.customers where id = new.customer_id;
  if new.pickup is null then new.pickup := coalesce(v_dow = any (c.pickup_weekdays), false); end if;
  if tg_op = 'INSERT' and coalesce(new.delivery_fee, 0) = 0 and coalesce(c.extra_delivery_fee, 0) > 0 and not new.pickup then
    select delivery_weekdays into v_regular from noodle.customer_locations where id = new.location_id;
    if v_regular is null or cardinality(v_regular) = 0 then v_regular := c.delivery_weekdays; end if;
    -- regular delivery days are the customer's days that are not pickup days
    if not (v_dow = any (coalesce(v_regular, '{}'))) or v_dow = any (coalesce(c.pickup_weekdays, '{}')) then
      new.delivery_fee := c.extra_delivery_fee;
    end if;
  end if;
  return new;
end $$;
drop trigger if exists delivery_terms on noodle.orders;
create trigger delivery_terms before insert on noodle.orders for each row execute function noodle.orders_delivery_terms();

-- earliest date: per-customer lead hours (before the cutoff time on the delivery day) for the logged-in customer
create or replace function noodle.earliest_delivery_date() returns date
language sql stable security definer set search_path = noodle, pg_temp as $$
  with s as (
    select coalesce(nullif((select value from noodle.settings where key = 'order_lead_days'),'')::int, 1) as lead,
           coalesce(nullif((select value from noodle.settings where key = 'order_cutoff_time'),''), '23:59')::time as cutoff,
           (now() at time zone 'Europe/Budapest') as local_now,
           (select order_lead_hours from noodle.customers where id = noodle.my_customer_id()) as hours)
  select case when hours is not null then
           ((local_now + make_interval(hours => hours))::date
             + case when (local_now + make_interval(hours => hours))::time > cutoff then 1 else 0 end)::date
         else (local_now::date + lead + case when local_now::time >= cutoff then 1 else 0 end)::date end
  from s
$$;

create or replace function noodle.delivery_date_problem(p_customer uuid, p_date date, p_location uuid default null)
returns text language plpgsql stable security definer set search_path = noodle, pg_temp as $$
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
  select delivery_weekdays into v_cw from noodle.customer_locations where id = p_location;
  if v_cw is null or cardinality(v_cw) = 0 then
    select delivery_weekdays into v_cw from noodle.customers where id = p_customer;
  end if;
  if v_cw is not null and cardinality(v_cw) > 0 then
    if not (v_dow = any (v_cw)) then return 'not_your_day'; end if;
    return '';                                   -- own days replace the factory-wide weekdays
  end if;
  v_fw := coalesce((select value from noodle.settings where key = 'order_weekdays'), '');
  if v_fw <> '' and not (v_dow::text = any (string_to_array(replace(v_fw, ' ', ''), ','))) then return 'no_delivery_day'; end if;
  return '';
end $$;

-- catalog: the customer's own minimum
create or replace function noodle.min_for(p_customer uuid, p_product uuid) returns numeric
language sql stable security definer set search_path = noodle, pg_temp as $$
  select coalesce((select min_qty from noodle.customer_prices where customer_id = p_customer and product_id = p_product),
                  (select min_order_qty from noodle.products where id = p_product), 0)
$$;
revoke all on function noodle.min_for(uuid, uuid) from public, anon;
grant execute on function noodle.min_for(uuid, uuid) to authenticated;

create or replace view noodle.my_catalog with (security_invoker = on) as
select p.id, p.code, p.name_zh, p.name_en, p.name_hu, p.description, p.unit,
       p.pack_size_g, p.shelf_life_days, p.storage,
       (case when noodle.my_role() = 'restaurant' then 0 else noodle.min_for(noodle.my_customer_id(), p.id) end)::numeric(12,3) as min_order_qty,
       p.sort,
       (case when noodle.my_role() = 'restaurant' then null
             else noodle.my_price(p.id) end)::numeric(12,2) as price,
       p.image_path
from noodle.products p
where p.active and p.visible_to_customers;
grant select on noodle.my_catalog to authenticated;

-- place_order: customer minimum, optional p_pickup (null = customer default for that weekday)
drop function if exists noodle.place_order(date, jsonb, text, uuid, uuid, boolean);
create or replace function noodle.place_order(p_delivery_date date, p_lines jsonb, p_notes text default null,
  p_customer_id uuid default null, p_location_id uuid default null, p_urgent boolean default false, p_pickup boolean default null)
returns uuid language plpgsql security definer set search_path = noodle, pg_temp as $$
declare v_cust uuid; v_loc uuid; v_order uuid; l jsonb; v_price numeric; v_min numeric; v_ok boolean; v_problem text;
        v_staff boolean := noodle.is_staff();
        v_internal boolean := noodle.my_role() = 'restaurant';
        v_urgent boolean := false;
        v_mode text := coalesce((select value from noodle.settings where key = 'urgent_orders'), 'all');
begin
  if v_staff then v_cust := p_customer_id; else v_cust := noodle.my_customer_id(); end if;
  if v_cust is null then raise exception 'no customer account'; end if;
  if not exists (select 1 from noodle.customers where id = v_cust and active) then
    raise exception 'customer inactive';
  end if;
  if noodle.my_role() = 'customer' and (select terms_version from noodle.profiles where user_id = auth.uid())
       is distinct from (select value from noodle.settings where key = 'terms_version') then
    raise exception 'terms not accepted';
  end if;

  v_loc := case when not v_staff and noodle.my_location_id() is not null then noodle.my_location_id() else p_location_id end;
  if v_loc is not null then
    if not exists (select 1 from noodle.customer_locations where id = v_loc and customer_id = v_cust and active) then
      raise exception 'store not available';
    end if;
  elsif exists (select 1 from noodle.customer_locations where customer_id = v_cust and active) then
    raise exception 'store required';
  end if;

  if p_delivery_date < (now() at time zone 'Europe/Budapest')::date then raise exception 'delivery date in the past'; end if;
  if v_staff then
    v_urgent := coalesce(p_urgent, false);
  else
    v_problem := noodle.delivery_date_problem(v_cust, p_delivery_date, v_loc);
    if coalesce(p_urgent, false) then
      if v_mode = 'off' or (v_mode = 'internal' and not v_internal) then raise exception 'urgent orders not available'; end if;
      v_problem := '';
      v_urgent := true;
    end if;
    if v_problem <> '' then raise exception 'delivery date not allowed: %', v_problem; end if;
  end if;
  if jsonb_array_length(coalesce(p_lines,'[]'::jsonb)) = 0 then raise exception 'empty order'; end if;

  insert into noodle.orders(customer_id, location_id, delivery_date, notes, status, urgent, pickup)
  values (v_cust, v_loc, p_delivery_date, p_notes,
          case when v_staff or (v_internal and not v_urgent) then 'confirmed' else 'submitted' end, v_urgent, p_pickup)
  returning id into v_order;

  for l in select * from jsonb_array_elements(p_lines) loop
    continue when coalesce((l->>'qty')::numeric, 0) <= 0;
    select noodle.price_for(v_cust, p.id), noodle.min_for(v_cust, p.id),
           p.active and (p.visible_to_customers or v_staff)
      into v_price, v_min, v_ok
    from noodle.products p
    where p.id = (l->>'product_id')::uuid;
    if not coalesce(v_ok,false) then raise exception 'product not available'; end if;
    if not (v_internal or v_staff) and (l->>'qty')::numeric < v_min then
      raise exception 'below minimum order quantity';
    end if;
    insert into noodle.order_lines(order_id, product_id, qty, unit_price, pack_vacuum, portion_g)
    values (v_order, (l->>'product_id')::uuid, (l->>'qty')::numeric, v_price,
            case when l ? 'pack_vacuum' then coalesce((l->>'pack_vacuum')::boolean, false) end,
            case when l ? 'pack_vacuum' then nullif((l->>'portion_g')::int, 0) end);
  end loop;

  if not exists (select 1 from noodle.order_lines where order_id = v_order) then
    raise exception 'empty order';
  end if;
  return v_order;
end $$;
grant execute on function noodle.place_order(date, jsonb, text, uuid, uuid, boolean, boolean) to authenticated;

-- rules for the portal: own terms
create or replace function noodle.order_rules() returns jsonb
language sql stable security definer set search_path = noodle, pg_temp as $$
  select jsonb_build_object(
    'today', (now() at time zone 'Europe/Budapest')::date,
    'earliest', noodle.earliest_delivery_date(),
    'cutoff', (select value from noodle.settings where key = 'order_cutoff_time'),
    'lead_days', (select value from noodle.settings where key = 'order_lead_days'),
    'lead_hours', (select order_lead_hours from noodle.customers where id = noodle.my_customer_id()),
    'weekdays', (select value from noodle.settings where key = 'order_weekdays'),
    'extra_dates', coalesce((select value from noodle.settings where key = 'order_extra_dates'), ''),
    'closed_dates', (select string_agg(day::text, ',' order by day) from noodle.closed_days(current_date, current_date + 400)),
    'closed_list', (select coalesce(jsonb_agg(jsonb_build_object('date', day, 'name', name) order by day), '[]'::jsonb)
                      from noodle.closed_days(current_date, current_date + 400)),
    'holidays', (select coalesce(jsonb_agg(jsonb_build_object('date', day, 'name', name) order by day), '[]'::jsonb)
                   from noodle.holiday_days(current_date - 30, current_date + 400)),
    'my_weekdays', (select to_jsonb(delivery_weekdays) from noodle.customers where id = noodle.my_customer_id()),
    'pickup_weekdays', (select to_jsonb(pickup_weekdays) from noodle.customers where id = noodle.my_customer_id()),
    'extra_delivery_fee', (select extra_delivery_fee from noodle.customers where id = noodle.my_customer_id()),
    'my_location', noodle.my_location_id(),
    'urgent', case coalesce((select value from noodle.settings where key = 'urgent_orders'), 'all')
                when 'all' then true when 'internal' then noodle.my_role() = 'restaurant' else false end,
    'locations', (select coalesce(jsonb_agg(jsonb_build_object('id', l.id, 'name', l.name, 'address', l.address,
                                     'weekdays', l.delivery_weekdays) order by l.sort, l.name), '[]'::jsonb)
                    from noodle.customer_locations l
                   where l.customer_id = noodle.my_customer_id() and l.active
                     and (noodle.my_location_id() is null or l.id = noodle.my_location_id())))
$$;
revoke all on function noodle.place_order(date, jsonb, text, uuid, uuid, boolean, boolean) from public, anon;
grant execute on function noodle.place_order(date, jsonb, text, uuid, uuid, boolean, boolean) to authenticated;

-- monthly_report gained a 'delivery_fees' section (per customer / store: orders, value), inserted before 'samples'
-- (applied on the live database with a replace() of the function body).
