-- =====================================================================
-- EPOCH Team Management Tool — PostgreSQL schema (Supabase)
-- Roles: admin / staff. Staff are paid by commission on approved sales.
-- =====================================================================

-- ---------- Admin e-mail list ----------
-- Anyone who signs up with an e-mail in this table becomes an admin automatically.
create table public.admin_emails (
  email text primary key
);
alter table public.admin_emails enable row level security;  -- no policies: hidden from the app

-- ---------- Profiles (one per login) ----------
create table public.profiles (
  id              uuid primary key references auth.users(id) on delete cascade,
  full_name       text not null default '',
  email           text not null,
  phone           text,
  position        text not null default 'Sales Assistant',
  role            text not null default 'staff'   check (role in ('admin','staff')),
  status          text not null default 'pending' check (status in ('pending','active','inactive')),
  commission_rate numeric(5,2) not null default 5.00 check (commission_rate between 0 and 100),
  bank_name       text,
  bank_account    text,
  joined_on       date default current_date,
  created_at      timestamptz not null default now()
);
alter table public.profiles enable row level security;

create or replace function public.is_admin() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.profiles
                 where id = auth.uid() and role = 'admin' and status = 'active');
$$;

create or replace function public.is_active() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.profiles where id = auth.uid() and status = 'active');
$$;

-- New sign-up -> profile. Admin e-mails become active admins, others wait for approval.
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_admin boolean;
begin
  select exists (select 1 from public.admin_emails a where lower(a.email) = lower(new.email)) into v_admin;
  insert into public.profiles (id, email, full_name, phone, role, status, position)
  values (new.id, new.email,
          coalesce(new.raw_user_meta_data->>'full_name', ''),
          new.raw_user_meta_data->>'phone',
          case when v_admin then 'admin' else 'staff' end,
          case when v_admin then 'active' else 'pending' end,
          case when v_admin then 'Administrator' else 'Sales Assistant' end);
  return new;
end $$;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

-- Adding an admin e-mail later promotes an existing account too.
create or replace function public.sync_admin_email() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  update public.profiles
     set role = 'admin', status = 'active', position = 'Administrator'
   where lower(email) = lower(new.email);
  return new;
end $$;
create trigger on_admin_email_added after insert on public.admin_emails
  for each row execute function public.sync_admin_email();

-- Staff may edit their own name/phone/bank details only. Nobody can change their own role/status.
create or replace function public.profiles_guard() returns trigger
language plpgsql set search_path = '' as $$
begin
  if auth.uid() is not null then
    if new.id = auth.uid() and (new.role is distinct from old.role or new.status is distinct from old.status) then
      raise exception 'You cannot change your own role or status';
    end if;
    if not public.is_admin() and (
         new.role is distinct from old.role or new.status is distinct from old.status
      or new.commission_rate is distinct from old.commission_rate or new.position is distinct from old.position
      or new.joined_on is distinct from old.joined_on or new.email is distinct from old.email) then
      raise exception 'Only an admin can change role, status, position or commission rate';
    end if;
  end if;
  return new;
end $$;
create trigger profiles_guard before update on public.profiles
  for each row execute function public.profiles_guard();

-- ---------- Monthly tasks ----------
create table public.tasks (
  id           uuid primary key default gen_random_uuid(),
  title        text not null,
  description  text,
  assigned_to  uuid references public.profiles(id) on delete set null,
  created_by   uuid references public.profiles(id) on delete set null default auth.uid(),
  period       date not null default date_trunc('month', current_date)::date,  -- month the task belongs to
  due_date     date,
  priority     text not null default 'medium' check (priority in ('high','medium','low')),
  status       text not null default 'todo'   check (status in ('todo','in_progress','review','done')),
  progress     int  not null default 0 check (progress between 0 and 100),
  completed_at timestamptz,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);
alter table public.tasks enable row level security;

create or replace function public.tasks_before_write() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'UPDATE' and auth.uid() is not null and not public.is_admin() then
    if (new.title, new.description, new.assigned_to, new.created_by, new.period, new.due_date, new.priority)
       is distinct from
       (old.title, old.description, old.assigned_to, old.created_by, old.period, old.due_date, old.priority) then
      raise exception 'Staff can only update the status and progress of a task';
    end if;
  end if;
  new.period := date_trunc('month', new.period)::date;
  if new.status = 'done' then
    new.progress := 100;
    if tg_op = 'INSERT' or old.status <> 'done' then new.completed_at := now(); end if;
  else
    new.completed_at := null;
  end if;
  new.updated_at := now();
  return new;
end $$;
create trigger tasks_before_write before insert or update on public.tasks
  for each row execute function public.tasks_before_write();

-- ---------- Daily work log ----------
create table public.work_logs (
  id         uuid primary key default gen_random_uuid(),
  staff_id   uuid not null references public.profiles(id) on delete cascade default auth.uid(),
  task_id    uuid references public.tasks(id) on delete set null,
  log_date   date not null default current_date,
  hours      numeric(4,1) check (hours between 0 and 24),
  summary    text not null,
  created_at timestamptz not null default now()
);
alter table public.work_logs enable row level security;

-- ---------- Sales (commission) ----------
create table public.sales (
  id                uuid primary key default gen_random_uuid(),
  staff_id          uuid not null references public.profiles(id) on delete restrict default auth.uid(),
  client_name       text not null,
  client_contact    text,
  product           text not null,
  sale_date         date not null default current_date,
  amount            numeric(12,2) not null check (amount > 0),
  commission_rate   numeric(5,2) not null default 0,
  commission_amount numeric(12,2) generated always as (round(amount * commission_rate / 100, 2)) stored,
  status            text not null default 'pending' check (status in ('pending','approved','rejected')),
  notes             text,
  review_note       text,
  reviewed_by       uuid references public.profiles(id) on delete set null,
  reviewed_at       timestamptz,
  created_at        timestamptz not null default now()
);
alter table public.sales enable row level security;

create or replace function public.sales_before_write() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_admin boolean := public.is_admin();
begin
  -- A sale that is already part of a PAID payment is locked.
  if tg_op in ('UPDATE','DELETE') and exists (
       select 1 from public.payments p
        where p.staff_id = old.staff_id and p.status = 'paid'
          and p.period = date_trunc('month', old.sale_date)::date) then
    raise exception 'This sale is part of a payment already marked as paid and cannot be changed';
  end if;
  if tg_op = 'DELETE' then return old; end if;

  if tg_op = 'INSERT' then
    if auth.uid() is not null and not v_admin then
      new.staff_id := auth.uid();
      new.status := 'pending';
      new.review_note := null;
    end if;
    select commission_rate into new.commission_rate from public.profiles where id = new.staff_id;
    if new.commission_rate is null then raise exception 'Unknown staff member'; end if;
  elsif new.staff_id is distinct from old.staff_id then
    select commission_rate into new.commission_rate from public.profiles where id = new.staff_id;
  end if;

  if new.status = 'pending' then
    new.reviewed_by := null; new.reviewed_at := null;
  elsif tg_op = 'INSERT' or new.status is distinct from old.status then
    new.reviewed_by := auth.uid(); new.reviewed_at := now();
  end if;
  return new;
end $$;

-- ---------- Monthly payments ----------
create table public.payments (
  id               uuid primary key default gen_random_uuid(),
  staff_id         uuid not null references public.profiles(id) on delete restrict,
  period           date not null,
  sales_count      int not null default 0,
  sales_total      numeric(12,2) not null default 0,
  commission_total numeric(12,2) not null default 0,
  bonus            numeric(12,2) not null default 0 check (bonus >= 0),
  deductions       numeric(12,2) not null default 0 check (deductions >= 0),
  net_amount       numeric(12,2) generated always as (commission_total + bonus - deductions) stored,
  status           text not null default 'pending' check (status in ('pending','paid')),
  paid_on          date,
  reference        text,
  notes            text,
  created_by       uuid references public.profiles(id) on delete set null default auth.uid(),
  paid_by          uuid references public.profiles(id) on delete set null,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  unique (staff_id, period)
);
alter table public.payments enable row level security;

create trigger sales_before_write before insert or update or delete on public.sales
  for each row execute function public.sales_before_write();

create or replace function public.payments_before_write() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.period := date_trunc('month', new.period)::date;
  if new.status = 'paid' and (tg_op = 'INSERT' or old.status <> 'paid') then
    new.paid_by := auth.uid();
    new.paid_on := coalesce(new.paid_on, current_date);
  elsif new.status = 'pending' then
    new.paid_by := null; new.paid_on := null;
  end if;
  new.updated_at := now();
  return new;
end $$;
create trigger payments_before_write before insert or update on public.payments
  for each row execute function public.payments_before_write();

-- Builds/refreshes the payroll for a month from APPROVED sales. Paid rows are never touched.
create or replace function public.generate_payroll(p_period date) returns integer
language plpgsql security definer set search_path = '' as $$
declare
  v_start date := date_trunc('month', p_period)::date;
  v_end   date := (date_trunc('month', p_period) + interval '1 month')::date;
  v_count int;
begin
  if not public.is_admin() then raise exception 'Only admins can generate payroll'; end if;
  insert into public.payments (staff_id, period, sales_count, sales_total, commission_total, created_by)
  select p.id, v_start, count(s.id), coalesce(sum(s.amount), 0), coalesce(sum(s.commission_amount), 0), auth.uid()
    from public.profiles p
    left join public.sales s on s.staff_id = p.id and s.status = 'approved'
                            and s.sale_date >= v_start and s.sale_date < v_end
   where p.role = 'staff'
   group by p.id, p.status
  having p.status = 'active' or count(s.id) > 0
  on conflict (staff_id, period) do update
     set sales_count = excluded.sales_count,
         sales_total = excluded.sales_total,
         commission_total = excluded.commission_total
   where public.payments.status = 'pending';
  get diagnostics v_count = row_count;
  return v_count;
end $$;

-- ---------- Monthly progress summary (respects RLS: staff only see themselves) ----------
create or replace function public.monthly_summary(p_period date)
returns table (
  staff_id uuid, full_name text, job_title text, status text,
  tasks_total bigint, tasks_done bigint, avg_progress numeric,
  hours_logged numeric, log_entries bigint,
  sales_count bigint, sales_total numeric, commission numeric, pending_sales bigint
)
language sql stable set search_path = '' as $$
  with m as (select date_trunc('month', p_period)::date as s,
                    (date_trunc('month', p_period) + interval '1 month')::date as e)
  select p.id, p.full_name, p.position, p.status,
    (select count(*) from public.tasks t where t.assigned_to = p.id and t.period = m.s),
    (select count(*) from public.tasks t where t.assigned_to = p.id and t.period = m.s and t.status = 'done'),
    (select coalesce(round(avg(t.progress)), 0) from public.tasks t where t.assigned_to = p.id and t.period = m.s),
    (select coalesce(sum(w.hours), 0) from public.work_logs w where w.staff_id = p.id and w.log_date >= m.s and w.log_date < m.e),
    (select count(*) from public.work_logs w where w.staff_id = p.id and w.log_date >= m.s and w.log_date < m.e),
    (select count(*) from public.sales x where x.staff_id = p.id and x.status = 'approved' and x.sale_date >= m.s and x.sale_date < m.e),
    (select coalesce(sum(x.amount), 0) from public.sales x where x.staff_id = p.id and x.status = 'approved' and x.sale_date >= m.s and x.sale_date < m.e),
    (select coalesce(sum(x.commission_amount), 0) from public.sales x where x.staff_id = p.id and x.status = 'approved' and x.sale_date >= m.s and x.sale_date < m.e),
    (select count(*) from public.sales x where x.staff_id = p.id and x.status = 'pending' and x.sale_date >= m.s and x.sale_date < m.e)
  from public.profiles p, m
  where p.role = 'staff' and p.status <> 'pending'
  order by p.full_name;
$$;

-- ---------- Activity log (who changed what) ----------
create table public.activity_log (
  id         bigint generated always as identity primary key,
  actor      uuid,
  action     text not null,
  entity     text not null,
  entity_id  uuid,
  details    jsonb,
  created_at timestamptz not null default now()
);
alter table public.activity_log enable row level security;

create or replace function public.log_activity() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'DELETE' then
    insert into public.activity_log (actor, action, entity, entity_id, details)
    values (auth.uid(), 'delete', tg_table_name, old.id, to_jsonb(old));
    return old;
  end if;
  insert into public.activity_log (actor, action, entity, entity_id, details)
  values (auth.uid(), lower(tg_op), tg_table_name, new.id, to_jsonb(new));
  return new;
end $$;
create trigger log_profiles after update or delete on public.profiles
  for each row execute function public.log_activity();
create trigger log_sales after insert or update or delete on public.sales
  for each row execute function public.log_activity();
create trigger log_payments after insert or update or delete on public.payments
  for each row execute function public.log_activity();
create trigger log_tasks after insert or delete on public.tasks
  for each row execute function public.log_activity();

-- ---------- Indexes ----------
create index on public.tasks (assigned_to, period);
create index on public.tasks (created_by);
create index on public.work_logs (staff_id, log_date);
create index on public.work_logs (task_id);
create index on public.sales (staff_id, sale_date);
create index on public.sales (reviewed_by);
create index on public.payments (period);
create index on public.payments (created_by);
create index on public.payments (paid_by);
create index on public.activity_log (created_at desc);

-- ---------- Row Level Security policies ----------
-- profiles
create policy "profiles: read own or admin" on public.profiles for select to authenticated
  using (id = (select auth.uid()) or (select public.is_admin()));
create policy "profiles: update own or admin" on public.profiles for update to authenticated
  using (id = (select auth.uid()) or (select public.is_admin()))
  with check (id = (select auth.uid()) or (select public.is_admin()));

-- tasks
create policy "tasks: read own or admin" on public.tasks for select to authenticated
  using (assigned_to = (select auth.uid()) or (select public.is_admin()));
create policy "tasks: admin insert" on public.tasks for insert to authenticated
  with check ((select public.is_admin()));
create policy "tasks: admin or assignee update" on public.tasks for update to authenticated
  using ((select public.is_admin()) or (assigned_to = (select auth.uid()) and (select public.is_active())))
  with check ((select public.is_admin()) or assigned_to = (select auth.uid()));
create policy "tasks: admin delete" on public.tasks for delete to authenticated
  using ((select public.is_admin()));

-- work_logs
create policy "logs: read own or admin" on public.work_logs for select to authenticated
  using (staff_id = (select auth.uid()) or (select public.is_admin()));
create policy "logs: insert own" on public.work_logs for insert to authenticated
  with check (staff_id = (select auth.uid()) and (select public.is_active()));
create policy "logs: update own" on public.work_logs for update to authenticated
  using (staff_id = (select auth.uid())) with check (staff_id = (select auth.uid()));
create policy "logs: delete own or admin" on public.work_logs for delete to authenticated
  using (staff_id = (select auth.uid()) or (select public.is_admin()));

-- sales
create policy "sales: read own or admin" on public.sales for select to authenticated
  using (staff_id = (select auth.uid()) or (select public.is_admin()));
create policy "sales: insert own or admin" on public.sales for insert to authenticated
  with check ((select public.is_admin()) or (staff_id = (select auth.uid()) and (select public.is_active())));
create policy "sales: admin update" on public.sales for update to authenticated
  using ((select public.is_admin())) with check ((select public.is_admin()));
create policy "sales: delete own pending or admin" on public.sales for delete to authenticated
  using ((select public.is_admin()) or (staff_id = (select auth.uid()) and status = 'pending'));

-- payments
create policy "payments: read own or admin" on public.payments for select to authenticated
  using (staff_id = (select auth.uid()) or (select public.is_admin()));
create policy "payments: admin insert" on public.payments for insert to authenticated
  with check ((select public.is_admin()));
create policy "payments: admin update" on public.payments for update to authenticated
  using ((select public.is_admin())) with check ((select public.is_admin()));
create policy "payments: admin delete" on public.payments for delete to authenticated
  using ((select public.is_admin()) and status = 'pending');

-- activity log
create policy "activity: admin read" on public.activity_log for select to authenticated
  using ((select public.is_admin()));

-- ---------- Permissions ----------
revoke all on all tables in schema public from anon;
grant select, insert, update, delete on all tables in schema public to authenticated;
revoke execute on function public.handle_new_user(), public.sync_admin_email(), public.log_activity(),
  public.sales_before_write(), public.payments_before_write(), public.tasks_before_write(), public.profiles_guard()
  from public, anon, authenticated;
revoke execute on function public.generate_payroll(date), public.monthly_summary(date),
  public.is_admin(), public.is_active() from public, anon;
grant execute on function public.generate_payroll(date), public.monthly_summary(date),
  public.is_admin(), public.is_active() to authenticated;

-- ---------- Admins ----------
-- Replace with the real login e-mails of Hishma, Ravindu and Hansa:
-- insert into public.admin_emails (email) values
--   ('hishma@example.com'), ('ravindu@example.com'), ('hansa@example.com');
