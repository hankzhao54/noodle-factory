-- 071: standing (repeating) orders. A customer gets the same order on fixed weekdays;
-- orders are generated every day for the next `lead_days` days (status confirmed, normal prices
-- and packing), skipping closed days and dates already generated. Deleting or cancelling a
-- generated order does not bring it back.
create table if not exists noodle.standing_orders (
  id uuid primary key default gen_random_uuid(),
  customer_id uuid not null references noodle.customers(id) on delete cascade,
  location_id uuid references noodle.customer_locations(id) on delete set null,
  weekdays smallint[] not null,                 -- ISO: 1 = Monday … 7 = Sunday
  lines jsonb not null,                         -- [{product_id, qty}]
  start_date date not null default current_date,
  end_date date,
  lead_days int not null default 14,
  notes text,
  active boolean not null default true,
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now()
);
alter table noodle.orders add column if not exists standing_id uuid references noodle.standing_orders(id) on delete set null;
create unique index if not exists orders_standing_day on noodle.orders(standing_id, delivery_date) where standing_id is not null;

alter table noodle.standing_orders enable row level security;
drop policy if exists standing_staff on noodle.standing_orders;
create policy standing_staff on noodle.standing_orders for all to authenticated
  using (noodle.is_staff()) with check (noodle.is_staff());
grant select, insert, update, delete on noodle.standing_orders to authenticated;

drop trigger if exists audit on noodle.standing_orders;
create trigger audit after insert or update or delete on noodle.standing_orders
  for each row execute function noodle.audit_trigger();

create or replace function noodle.generate_standing_orders(p_until date default null)
returns int language plpgsql security definer set search_path = noodle, pg_temp as $$
declare s noodle.standing_orders; d date; v_today date := (now() at time zone 'Europe/Budapest')::date;
        v_order uuid; l jsonb; n int := 0;
begin
  if auth.uid() is not null and not noodle.is_staff() then raise exception 'staff only'; end if;
  for s in select * from noodle.standing_orders where active loop
    for d in select g::date from generate_series(greatest(v_today, s.start_date),
                                                  least(coalesce(p_until, v_today + s.lead_days), coalesce(s.end_date, 'infinity'::date)),
                                                  interval '1 day') g loop
      continue when not (extract(isodow from d)::smallint = any (s.weekdays));
      continue when exists (select 1 from noodle.closed_days(d, d));
      continue when exists (select 1 from noodle.orders where standing_id = s.id and delivery_date = d);
      continue when not exists (select 1 from noodle.customers where id = s.customer_id and active);
      insert into noodle.orders(customer_id, location_id, delivery_date, notes, status, standing_id)
      values (s.customer_id, s.location_id, d,
              concat_ws(' · ', 'Állandó rendelés / 固定单', nullif(s.notes, '')), 'confirmed', s.id)
      returning id into v_order;
      for l in select * from jsonb_array_elements(s.lines) loop
        continue when coalesce((l->>'qty')::numeric, 0) <= 0;
        insert into noodle.order_lines(order_id, product_id, qty, unit_price)
        values (v_order, (l->>'product_id')::uuid, (l->>'qty')::numeric,
                noodle.price_for(s.customer_id, (l->>'product_id')::uuid));
      end loop;
      n := n + 1;
    end loop;
  end loop;
  return n;
end $$;
revoke all on function noodle.generate_standing_orders(date) from public, anon;
grant execute on function noodle.generate_standing_orders(date) to authenticated;

-- every day at 05:10 Budapest-ish (04:10 UTC)
select cron.unschedule(jobid) from cron.job where jobname = 'noodle-standing-orders';
select cron.schedule('noodle-standing-orders', '10 4 * * *', $$select noodle.generate_standing_orders()$$);
