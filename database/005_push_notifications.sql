-- =====================================================================
-- EPOCH Team Management — part 5: phone push notifications
-- Every new row in public.notifications is also sent as a push
-- notification to that person's phones/computers (where they turned it on).
-- Flow: insert notification -> trigger -> pg_net -> `send-push` Edge Function -> Web Push.
-- Keys live in Supabase Vault: `push_hook_secret` (made here) and the
-- VAPID key pair (made by the Edge Function on its first run).
-- Run AFTER 004_job_roles_admin_accounts.sql.
-- =====================================================================

create extension if not exists pg_net;

-- Devices that receive push notifications
create table public.push_subscriptions (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null references public.profiles(id) on delete cascade,
  endpoint     text not null unique,
  p256dh       text not null,
  auth         text not null,
  user_agent   text,
  created_at   timestamptz not null default now(),
  last_used_at timestamptz
);
alter table public.push_subscriptions enable row level security;
create index on public.push_subscriptions (user_id);

create policy "push: read own" on public.push_subscriptions for select to authenticated
  using (user_id = (select auth.uid()));
create policy "push: delete own" on public.push_subscriptions for delete to authenticated
  using (user_id = (select auth.uid()));

-- Save this device for the signed-in person (moves it over if someone else used this phone before)
create or replace function public.save_push_subscription(p_endpoint text, p_p256dh text, p_auth text, p_user_agent text default null)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null or not public.is_active() then raise exception 'Not signed in'; end if;
  if p_endpoint !~ '^https://' then raise exception 'Invalid push endpoint'; end if;
  insert into public.push_subscriptions (user_id, endpoint, p256dh, auth, user_agent)
  values (auth.uid(), p_endpoint, p_p256dh, p_auth, left(p_user_agent, 300))
  on conflict (endpoint) do update
     set user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth,
         user_agent = excluded.user_agent, created_at = now();
end $$;

-- Stop sending to this device (on sign-out or when turned off)
create or replace function public.remove_push_subscription(p_endpoint text)
returns void language sql security definer set search_path = '' as $$
  delete from public.push_subscriptions where endpoint = p_endpoint and user_id = auth.uid();
$$;

-- ---------- Secrets ----------
select vault.create_secret(encode(extensions.gen_random_bytes(32), 'hex'), 'push_hook_secret',
                           'Shared secret between the notifications trigger and the send-push function')
 where not exists (select 1 from vault.secrets where name = 'push_hook_secret');

-- For the send-push function only (service role)
create or replace function public.push_config() returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_object_agg(name, decrypted_secret), '{}'::jsonb)
    from vault.decrypted_secrets where name in ('push_hook_secret', 'vapid_public', 'vapid_private');
$$;

-- Stores the VAPID key pair once; returns the public key that is stored
create or replace function public.push_store_vapid(p_public text, p_private text) returns text
language plpgsql security definer set search_path = '' as $$
declare v_pub text;
begin
  perform pg_advisory_xact_lock(hashtext('push_store_vapid'));
  select decrypted_secret into v_pub from vault.decrypted_secrets where name = 'vapid_public';
  if v_pub is null then
    perform vault.create_secret(p_private, 'vapid_private', 'Web Push private key');
    perform vault.create_secret(p_public, 'vapid_public', 'Web Push public key');
    v_pub := p_public;
  end if;
  return v_pub;
end $$;

-- ---------- Send a push for every new notification ----------
create or replace function public.notifications_push() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_secret text;
begin
  if not exists (select 1 from public.push_subscriptions where user_id = new.user_id) then
    return new;
  end if;
  select decrypted_secret into v_secret from vault.decrypted_secrets where name = 'push_hook_secret';
  perform net.http_post(
    url     := 'https://yghbownayafwyohinyzo.supabase.co/functions/v1/send-push',
    body    := jsonb_build_object('notification_id', new.id),
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-push-secret', v_secret),
    timeout_milliseconds := 10000);
  return new;
exception when others then
  return new;  -- a push problem must never block the notification itself
end $$;

create trigger notifications_push after insert on public.notifications
  for each row execute function public.notifications_push();

-- ---------- Permissions ----------
revoke all on public.push_subscriptions from anon;
grant select, delete on public.push_subscriptions to authenticated;
revoke insert, update on public.push_subscriptions from authenticated;

revoke execute on function public.save_push_subscription(text, text, text, text), public.remove_push_subscription(text),
  public.push_config(), public.push_store_vapid(text, text), public.notifications_push() from public, anon;
grant execute on function public.save_push_subscription(text, text, text, text), public.remove_push_subscription(text) to authenticated;
revoke execute on function public.push_config(), public.push_store_vapid(text, text), public.notifications_push() from authenticated;
grant execute on function public.push_config(), public.push_store_vapid(text, text) to service_role;

-- "Send a test" button on My Profile
create or replace function public.send_test_notification() returns void
language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null or not public.is_active() then raise exception 'Not signed in'; end if;
  insert into public.notifications (user_id, title, body, link)
  values (auth.uid(), 'Test notification', 'Notifications are working on your device.', '#/profile');
end $$;
revoke execute on function public.send_test_notification() from public, anon;
grant execute on function public.send_test_notification() to authenticated;
