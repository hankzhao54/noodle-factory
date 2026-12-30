-- 073: customers.pack_fee_included — packing (vacuum / portions) is part of this customer's price:
-- order_lines_packing() sets no packing fees for its lines, and the portal hides the packing choice.
alter table noodle.customers add column if not exists pack_fee_included boolean not null default false;
-- order_lines_packing(): "if c.type = 'internal' or c.pack_fee_included then fees := 0" (rest unchanged, see 0xx packing migration)

-- place_order(): urgent orders still need the customer's own lead time (order_lead_hours) — applied live:
--   if (select order_lead_hours from customers where id = v_cust) is not null and p_delivery_date < earliest_delivery_date()
--   then raise exception 'delivery date not allowed: too_late';
