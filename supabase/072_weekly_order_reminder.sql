-- =====================================================================
-- 072 · 每周日 18:00（布达佩斯时间）Slack 自动提醒订面条
--   Uses pg_cron + pg_net → Edge Function noodle-order-email (event: 'weekly_reminder').
--   Posts to the dedicated Slack Incoming Webhook secret SLACK_WEBHOOK_REMINDER.
--   Automatically lists own restaurants (type = 'internal', active, not sample)
--   that have not yet ordered for next week's delivery day (next Thursday).
--   DST-safe: pg_cron triggers at UTC 16:00 and 17:00 every Sunday; SQL checks
--   extract(hour from now() at time zone 'Europe/Budapest') = 18 so it always
--   fires exactly once at 18:00 Budapest time year-round.
-- =====================================================================

create extension if not exists pg_cron with schema extensions;

insert into noodle.settings (key, value) values
  ('slack_reminder_mode', 'on')
on conflict (key) do nothing;

-- payload for the weekly Slack reminder (service_role only, verified by shared hook secret)
create or replace function noodle.weekly_order_reminder_payload(p_secret text) returns jsonb
language plpgsql stable security definer set search_path = noodle, pg_temp as $$
declare
  v_today date := (now() at time zone 'Europe/Budapest')::date;
  v_dow int := extract(isodow from v_today)::int;
  -- next Thursday (if today is Thursday, target next week's Thursday; on Sunday -> +4 days)
  v_delta int := case when (4 - v_dow + 7) % 7 = 0 then 7 else (4 - v_dow + 7) % 7 end;
  v_target date := v_today + v_delta;
  v_cutoff text := coalesce((select value from noodle.settings where key = 'order_cutoff_time'), '08:00');
  v_app text := coalesce((select value from noodle.settings where key = 'app_url'), 'https://noodle.101bistro.hu');
  v_mode text := coalesce((select value from noodle.settings where key = 'slack_reminder_mode'), 'on');
  v_webhook text;
  v_missing jsonb;
  v_ordered jsonb;
begin
  if p_secret is null or p_secret is distinct from
     (select decrypted_secret from vault.decrypted_secrets where name = 'noodle_email_hook') then
    raise exception 'bad hook secret';
  end if;

  select decrypted_secret into v_webhook from vault.decrypted_secrets where name = 'slack_webhook_reminder';

  -- Check which active own restaurants already have a non-cancelled order for the upcoming delivery window
  -- (between tomorrow and v_target + 2 days, so special extra dates like Wed 23 Dec also count as ordered)
  with stores as (
    select c.id, c.name
    from noodle.customers c
    where c.active and c.type = 'internal' and not coalesce(c.is_sample, false)
  ),
  has_order as (
    select distinct o.customer_id
    from noodle.orders o
    where o.status <> 'cancelled'
      and not coalesce(o.is_sample, false)
      and o.delivery_date between (v_today + 1) and (v_target + 2)
  )
  select
    coalesce(jsonb_agg(s.name order by s.name) filter (where h.customer_id is null), '[]'::jsonb),
    coalesce(jsonb_agg(s.name order by s.name) filter (where h.customer_id is not null), '[]'::jsonb)
  into v_missing, v_ordered
  from stores s
  left join has_order h on h.customer_id = s.id;

  return jsonb_build_object(
    'delivery_date', v_target,
    'cutoff', v_cutoff,
    'app_url', v_app,
    'mode', v_mode,
    'webhook_url', v_webhook,
    'missing', v_missing,
    'ordered', v_ordered
  );
end $$;

-- Called by pg_cron every Sunday at UTC 16:00 & 17:00; only fires at 18:00 Europe/Budapest.
create or replace function noodle.queue_weekly_order_reminder(p_force boolean default false) returns void
language plpgsql security definer set search_path = noodle, pg_temp as $$
declare
  v_secret text;
  v_local timestamp := now() at time zone 'Europe/Budapest';
begin
  if not p_force then
    if coalesce((select value from noodle.settings where key = 'slack_reminder_mode'), 'on') <> 'on' then
      return;
    end if;
    if extract(isodow from v_local)::int <> 7 or extract(hour from v_local)::int <> 18 then
      return;
    end if;
  end if;

  select decrypted_secret into v_secret from vault.decrypted_secrets where name = 'noodle_email_hook';
  perform net.http_post(
    url := 'https://fuqkjwfbwtnkukxoytfj.supabase.co/functions/v1/noodle-order-email',
    body := jsonb_build_object('event', 'weekly_reminder'),
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-noodle-hook', v_secret),
    timeout_milliseconds := 10000
  );
exception when others then
  raise warning 'weekly order reminder queue failed: %', sqlerrm;
end $$;

-- Admin button in EmailSettings: send a test reminder right now
create or replace function noodle.slack_reminder_test() returns void
language plpgsql security definer set search_path = noodle, pg_temp as $$
begin
  if not noodle.is_admin() then raise exception 'not allowed'; end if;
  perform noodle.queue_weekly_order_reminder(true);
end $$;

revoke execute on function noodle.weekly_order_reminder_payload(text) from public, anon, authenticated;
revoke execute on function noodle.queue_weekly_order_reminder(boolean) from public, anon, authenticated;
revoke execute on function noodle.slack_reminder_test() from public, anon;
grant execute on function noodle.weekly_order_reminder_payload(text) to service_role;
grant execute on function noodle.slack_reminder_test() to authenticated;

-- Register idempotent pg_cron schedule (UTC 16:00 and 17:00 on Sundays -> always 18:00 Budapest)
do $$
declare v_id bigint;
begin
  select jobid into v_id from cron.job where jobname = 'noodle-weekly-order-reminder';
  if v_id is not null then perform cron.unschedule(v_id); end if;
  perform cron.schedule(
    'noodle-weekly-order-reminder',
    '0 16,17 * * 0',
    $cmd$select noodle.queue_weekly_order_reminder(false);$cmd$
  );
end $$;

notify pgrst, 'reload schema';
