-- =====================================================================
-- EPOCH Team Management — part 4: job roles + accounts created by admins
-- Admins create staff logins (email + starting password) through the
-- `admin-users` Edge Function. Self sign-up is no longer used.
-- Run AFTER 003_partner_shares.sql.
-- =====================================================================

-- ---------- Job roles ----------
create table public.job_roles (
  id                 uuid primary key default gen_random_uuid(),
  name               text not null unique,
  description        text,
  default_commission numeric(5,2) not null default 0 check (default_commission between 0 and 100),
  created_at         timestamptz not null default now()
);
alter table public.job_roles enable row level security;

insert into public.job_roles (name, description, default_commission)
values ('Sales Assistant', 'Sells EPOCH systems and earns commission on approved sales', 5)
on conflict (name) do nothing;

alter table public.profiles add column job_role_id uuid references public.job_roles(id) on delete set null;
create index on public.profiles (job_role_id);
update public.profiles set job_role_id = (select id from public.job_roles where name = 'Sales Assistant')
 where role = 'staff' and position = 'Sales Assistant' and job_role_id is null;

-- Position text follows the chosen job role
create or replace function public.profiles_sync_position() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.job_role_id is not null and (tg_op = 'INSERT' or new.job_role_id is distinct from old.job_role_id) then
    select name into new.position from public.job_roles where id = new.job_role_id;
  end if;
  return new;
end $$;
create trigger profiles_sync_position before insert or update of job_role_id on public.profiles
  for each row execute function public.profiles_sync_position();

-- Renaming a job role renames everyone's position
create or replace function public.job_roles_after_update() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.name is distinct from old.name then
    update public.profiles set position = new.name where job_role_id = new.id;
  end if;
  return null;
end $$;
create trigger job_roles_after_update after update on public.job_roles
  for each row execute function public.job_roles_after_update();

create trigger log_job_roles after insert or update or delete on public.job_roles
  for each row execute function public.log_activity();

-- Staff can't change their own job role either
create or replace function public.profiles_guard() returns trigger
language plpgsql set search_path = '' as $$
declare v_others numeric;
begin
  if auth.uid() is not null then
    if new.id = auth.uid() and (new.role is distinct from old.role or new.status is distinct from old.status) then
      raise exception 'You cannot change your own role or status';
    end if;
    if not public.is_admin() and (
         new.role is distinct from old.role or new.status is distinct from old.status
      or new.commission_rate is distinct from old.commission_rate or new.position is distinct from old.position
      or new.joined_on is distinct from old.joined_on or new.email is distinct from old.email
      or new.share_percent is distinct from old.share_percent or new.job_role_id is distinct from old.job_role_id) then
      raise exception 'Only an admin can change role, status, job role, commission or share';
    end if;
  end if;
  if new.role <> 'admin' then new.share_percent := 0; end if;
  select coalesce(sum(share_percent), 0) into v_others from public.profiles where role = 'admin' and id <> new.id;
  if v_others + new.share_percent > 100 then
    raise exception 'Partner shares would add up to more than 100%%. Other partners already have % %%', v_others;
  end if;
  return new;
end $$;

-- ---------- New accounts ----------
-- 1. E-mail on the partner list  -> active partner admin with their share
-- 2. Created by an admin (app_metadata.created_by_admin, only settable with the service key)
--                                 -> active account with the chosen access and job role
-- 3. Anything else (self sign-up) -> waits for approval
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_share    numeric;
  v_by_admin boolean := coalesce((new.raw_app_meta_data->>'created_by_admin')::boolean, false);
  v_role     text    := case when new.raw_app_meta_data->>'role' = 'admin' then 'admin' else 'staff' end;
  v_job      uuid    := nullif(new.raw_app_meta_data->>'job_role_id', '')::uuid;
  v_comm     numeric := nullif(new.raw_app_meta_data->>'commission_rate', '')::numeric;
  v_job_name text;
  v_job_comm numeric;
begin
  select a.share_percent into v_share from public.admin_emails a where lower(a.email) = lower(new.email);
  select name, default_commission into v_job_name, v_job_comm from public.job_roles where id = v_job;

  if v_share is not null then
    insert into public.profiles (id, email, full_name, phone, role, status, position, share_percent, commission_rate)
    values (new.id, new.email, coalesce(new.raw_user_meta_data->>'full_name', ''), new.raw_user_meta_data->>'phone',
            'admin', 'active', 'Partner / Administrator', v_share, 0);
  elsif v_by_admin then
    insert into public.profiles (id, email, full_name, phone, role, status, position, job_role_id,
                                 commission_rate, share_percent, joined_on)
    values (new.id, new.email, coalesce(new.raw_user_meta_data->>'full_name', ''), new.raw_user_meta_data->>'phone',
            v_role, 'active',
            coalesce(v_job_name, case when v_role = 'admin' then 'Administrator' else 'Staff' end),
            v_job,
            case when v_role = 'admin' then 0 else coalesce(v_comm, v_job_comm, 0) end,
            0, public.lk_today());
  else
    insert into public.profiles (id, email, full_name, phone, role, status, position, share_percent, commission_rate)
    values (new.id, new.email, coalesce(new.raw_user_meta_data->>'full_name', ''), new.raw_user_meta_data->>'phone',
            'staff', 'pending', 'Sales Assistant', 0, 5);
    perform public.notify_admins('New staff sign-up',
      coalesce(nullif(new.raw_user_meta_data->>'full_name', ''), new.email) || ' is waiting for approval', '#/staff');
  end if;
  return new;
end $$;

-- ---------- Security ----------
create policy "roles: active users read" on public.job_roles for select to authenticated
  using ((select public.is_active()));
create policy "roles: admin insert" on public.job_roles for insert to authenticated
  with check ((select public.is_admin()));
create policy "roles: admin update" on public.job_roles for update to authenticated
  using ((select public.is_admin())) with check ((select public.is_admin()));
create policy "roles: admin delete" on public.job_roles for delete to authenticated
  using ((select public.is_admin()));

revoke all on all tables in schema public from anon;
grant select, insert, update, delete on all tables in schema public to authenticated;
revoke execute on function public.profiles_sync_position(), public.job_roles_after_update(), public.handle_new_user()
  from public, anon, authenticated;
