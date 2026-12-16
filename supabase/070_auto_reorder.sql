-- 070: automatic reorder. A material can be set to order itself: when a stock decrease
-- takes it below its minimum (the manual minimum, or the automatic one) and no purchase order
-- for it is open yet, a purchase order to its default supplier is created and marked "ordered",
-- which sends the usual Slack / email message to the supplier.
alter table noodle.materials
  add column if not exists auto_reorder boolean not null default false,
  add column if not exists reorder_qty numeric(12,3);

create or replace function noodle.maybe_auto_reorder(p_material uuid)
returns bigint language plpgsql security definer set search_path = noodle, pg_temp as $$
declare m noodle.materials; s record; v_po uuid; v_no bigint;
begin
  select * into m from noodle.materials where id = p_material;
  if m.id is null or not m.auto_reorder or m.default_supplier_id is null or coalesce(m.reorder_qty, 0) <= 0 then return null; end if;
  select on_hand, min_stock into s from noodle.material_stock where id = m.id;
  if s.on_hand is null or s.on_hand >= coalesce(s.min_stock, 0) then return null; end if;
  -- already on its way: an open purchase order with this material
  if exists (select 1 from noodle.purchase_order_lines l join noodle.purchase_orders po on po.id = l.po_id
             where l.material_id = m.id and po.status in ('draft','ordered')) then return null; end if;
  insert into noodle.purchase_orders(supplier_id, status, order_date, notes)
  values (m.default_supplier_id, 'draft', (now() at time zone 'Europe/Budapest')::date,
          format('Automatikus rendelés: készlet %s %s < %s %s / 自动下单：库存低于最低值',
                 round(s.on_hand, 2), m.unit, round(s.min_stock, 2), m.unit))
  returning id, no into v_po, v_no;
  insert into noodle.purchase_order_lines(po_id, material_id, qty, unit_price)
  values (v_po, m.id, m.reorder_qty, m.cost_per_unit);
  update noodle.purchase_orders set status = 'ordered' where id = v_po;   -- fires the supplier message
  return v_no;
end $$;
revoke all on function noodle.maybe_auto_reorder(uuid) from public, anon;

create or replace function noodle.auto_reorder_trigger()
returns trigger language plpgsql security definer set search_path = noodle, pg_temp as $$
begin
  if new.material_id is not null and new.qty < 0 then
    perform noodle.maybe_auto_reorder(new.material_id);
  end if;
  return null;
exception when others then
  raise warning 'auto reorder failed: %', sqlerrm;
  return null;
end $$;

drop trigger if exists stock_movements_auto_reorder on noodle.stock_movements;
create trigger stock_movements_auto_reorder after insert on noodle.stock_movements
  for each row execute function noodle.auto_reorder_trigger();
