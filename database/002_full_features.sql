-- =====================================================================
-- EPOCH Team Management — part 2: attendance, leave, announcements,
-- notifications, documents. Run AFTER schema.sql.
-- =====================================================================

-- Sri Lanka "today" (the database clock runs in UTC)
create or replace function public.lk_today() returns date
language sql stable set search_path = '' as $$ select (now() at time zone 'Asia/Colombo')::date $$;

create or replace function public.fmt_lkr(n numeric) returns text
language sql immutable set search_path = '' as $$ select 'LKR ' || to_char(coalesce(n, 0), 'FM999,999,999,990.00') $$;

-- ---------- Notifications ----------
create table public.notifications (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null references public.profiles(id) on delete cascade,
  title      text not null,
  body       text,
  link       text,
  read_at    timestamptz,
  created_at timestamptz not null default now()
);
alter table public.notifications enable row level security;
create index on public.notifications (user_id, created_at desc);

-- Send to one person (never to yourself)
create or replace function public.notify(p_user uuid, p_title text, p_body text default null, p_link text default null)
returns void language sql security definer set search_path = '' as $$
  insert into public.notifications (user_id, title, body, link)
  select p_user, p_title, p_body, p_link
   where p_user is not null and p_user is distinct from auth.uid();
$$;

-- Send to every active admin (except yourself)
create or replace function public.notify_admins(p_title text, p_body text default null, p_link text default null)
returns void language sql security definer set search_path = '' as $$
  insert into public.notifications (user_id, title, body, link)
  select id, p_title, p_body, p_link from public.profiles
   where role = 'admin' and status = 'active' and id is distinct from auth.uid();
$$;

-- New sign-ups: also tell the admins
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
  if not v_admin then
    perform public.notify_admins('New staff sign-up',
      coalesce(nullif(new.raw_user_meta_data->>'full_name', ''), new.email) || ' is waiting for approval', '#/staff');
  end if;
  return new;
end $$;

-- Tasks: tell the assignee; tell admins when staff finish one
create or replace function public.trg_notify_tasks() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.assigned_to is not null and (tg_op = 'INSERT' or new.assigned_to is distinct from old.assigned_to) then
    perform public.notify(new.assigned_to, 'New task assigned',
      new.title || coalesce(' · due ' || to_char(new.due_date, 'DD Mon'), ''), '#/tasks');
  end if;
  if tg_op = 'UPDATE' and new.status = 'done' and old.status <> 'done' and not public.is_admin() then
    perform public.notify_admins('Task completed',
      (select full_name from public.profiles where id = new.assigned_to) || ' finished “' || new.title || '”', '#/tasks');
  end if;
  return null;
end $$;
create trigger notify_tasks after insert or update of assigned_to, status on public.tasks
  for each row execute function public.trg_notify_tasks();

-- Sales: admins hear about new pending sales; staff hear the decision
create or replace function public.trg_notify_sales() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_name text := (select full_name from public.profiles where id = new.staff_id);
begin
  if tg_op = 'INSERT' and new.status = 'pending' then
    perform public.notify_admins('Sale waiting for approval',
      v_name || ' · ' || public.fmt_lkr(new.amount) || ' · ' || new.client_name, '#/sales');
  elsif new.status in ('approved', 'rejected') and (tg_op = 'INSERT' or new.status is distinct from old.status) then
    perform public.notify(new.staff_id, 'Sale ' || new.status,
      new.client_name || ' · ' || public.fmt_lkr(new.amount) ||
      case when new.status = 'approved' then ' · your commission ' || public.fmt_lkr(new.commission_amount)
           else coalesce(' · ' || new.review_note, '') end, '#/sales');
  end if;
  return null;
end $$;
create trigger notify_sales after insert or update of status on public.sales
  for each row execute function public.trg_notify_sales();

-- Payments: staff hear when they are paid
create or replace function public.trg_notify_payments() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.status = 'paid' and (tg_op = 'INSERT' or old.status <> 'paid') then
    perform public.notify(new.staff_id, 'Payment sent',
      public.fmt_lkr(new.net_amount) || ' for ' || to_char(new.period, 'FMMonth YYYY') ||
      coalesce(' · ref ' || new.reference, ''), '#/payments');
  end if;
  return null;
end $$;
create trigger notify_payments after insert or update of status on public.payments
  for each row execute function public.trg_notify_payments();

-- ---------- Attendance ----------
create table public.attendance (
  id         uuid primary key default gen_random_uuid(),
  staff_id   uuid not null references public.profiles(id) on delete cascade default auth.uid(),
  work_date  date not null default public.lk_today(),
  check_in   timestamptz,
  check_out  timestamptz,
  note       text,
  created_at timestamptz not null default now(),
  unique (staff_id, work_date),
  check (check_out is null or check_in is null or check_out >= check_in)
);
alter table public.attendance enable row level security;
create index on public.attendance (work_date);

-- Staff can only check in today (time set by the server) and check out once.
create or replace function public.attendance_before_write() returns trigger
language plpgsql set search_path = '' as $$
begin
  if auth.uid() is not null and not public.is_admin() then
    if tg_op = 'INSERT' then
      new.staff_id := auth.uid(); new.work_date := public.lk_today();
      new.check_in := now(); new.check_out := null;
    else
      if (new.staff_id, new.work_date, new.check_in) is distinct from (old.staff_id, old.work_date, old.check_in) then
        raise exception 'You can only check out or add a note';
      end if;
      if old.check_out is not null and new.check_out is distinct from old.check_out then
        raise exception 'You have already checked out today';
      end if;
      if new.check_out is not null then new.check_out := now(); end if;
    end if;
  end if;
  return new;
end $$;
create trigger attendance_before_write before insert or update on public.attendance
  for each row execute function public.attendance_before_write();

-- ---------- Leave requests ----------
create table public.leave_requests (
  id          uuid primary key default gen_random_uuid(),
  staff_id    uuid not null references public.profiles(id) on delete cascade default auth.uid(),
  leave_type  text not null default 'annual' check (leave_type in ('annual','sick','casual','unpaid','other')),
  start_date  date not null,
  end_date    date not null,
  days        int generated always as (end_date - start_date + 1) stored,
  reason      text,
  status      text not null default 'pending' check (status in ('pending','approved','rejected','cancelled')),
  review_note text,
  reviewed_by uuid references public.profiles(id) on delete set null,
  reviewed_at timestamptz,
  created_at  timestamptz not null default now(),
  check (end_date >= start_date)
);
alter table public.leave_requests enable row level security;
create index on public.leave_requests (staff_id, start_date);
create index on public.leave_requests (reviewed_by);

create or replace function public.leave_before_write() returns trigger
language plpgsql set search_path = '' as $$
begin
  if auth.uid() is not null and not public.is_admin() then
    if tg_op = 'INSERT' then
      new.staff_id := auth.uid(); new.status := 'pending'; new.review_note := null;
    elsif old.status <> 'pending' or new.status <> 'cancelled'
       or (new.staff_id, new.leave_type, new.start_date, new.end_date, new.reason)
          is distinct from (old.staff_id, old.leave_type, old.start_date, old.end_date, old.reason) then
      raise exception 'You can only cancel a request that is still pending';
    end if;
  end if;
  if new.status in ('approved','rejected') and (tg_op = 'INSERT' or new.status is distinct from old.status) then
    new.reviewed_by := auth.uid(); new.reviewed_at := now();
  elsif new.status = 'pending' then
    new.reviewed_by := null; new.reviewed_at := null;
  end if;
  return new;
end $$;
create trigger leave_before_write before insert or update on public.leave_requests
  for each row execute function public.leave_before_write();

create or replace function public.trg_notify_leave() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'INSERT' and new.status = 'pending' then
    perform public.notify_admins('Leave request',
      (select full_name from public.profiles where id = new.staff_id) || ' · ' || new.days || ' day(s) from ' ||
      to_char(new.start_date, 'DD Mon') || ' (' || new.leave_type || ')', '#/leave');
  elsif tg_op = 'UPDATE' and new.status in ('approved','rejected') and new.status is distinct from old.status then
    perform public.notify(new.staff_id, 'Leave ' || new.status,
      to_char(new.start_date, 'DD Mon') || ' – ' || to_char(new.end_date, 'DD Mon') || coalesce(' · ' || new.review_note, ''), '#/leave');
  end if;
  return null;
end $$;
create trigger notify_leave after insert or update of status on public.leave_requests
  for each row execute function public.trg_notify_leave();

-- ---------- Announcements ----------
create table public.announcements (
  id         uuid primary key default gen_random_uuid(),
  title      text not null,
  body       text not null,
  pinned     boolean not null default false,
  created_by uuid references public.profiles(id) on delete set null default auth.uid(),
  created_at timestamptz not null default now()
);
alter table public.announcements enable row level security;
create index on public.announcements (created_by);

create or replace function public.trg_notify_announcement() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.notifications (user_id, title, body, link)
  select id, 'Announcement: ' || new.title, left(new.body, 140), '#/announcements'
    from public.profiles where status = 'active' and id is distinct from auth.uid();
  return null;
end $$;
create trigger notify_announcement after insert on public.announcements
  for each row execute function public.trg_notify_announcement();

-- ---------- Documents (files live in the private storage bucket) ----------
create table public.documents (
  id          uuid primary key default gen_random_uuid(),
  staff_id    uuid not null references public.profiles(id) on delete cascade,
  doc_type    text not null default 'other' check (doc_type in ('contract','id','certificate','cv','bank','other')),
  title       text not null,
  file_path   text not null unique,
  file_size   bigint,
  uploaded_by uuid references public.profiles(id) on delete set null default auth.uid(),
  created_at  timestamptz not null default now()
);
alter table public.documents enable row level security;
create index on public.documents (staff_id);
create index on public.documents (uploaded_by);

insert into storage.buckets (id, name, public, file_size_limit)
values ('staff-documents', 'staff-documents', false, 10485760)
on conflict (id) do nothing;

-- Files are stored as <staff id>/<file>. Staff see their own folder, admins see all.
create policy "docs: read own or admin" on storage.objects for select to authenticated
  using (bucket_id = 'staff-documents' and ((storage.foldername(name))[1] = (select auth.uid())::text or (select public.is_admin())));
create policy "docs: upload own or admin" on storage.objects for insert to authenticated
  with check (bucket_id = 'staff-documents' and (((storage.foldername(name))[1] = (select auth.uid())::text and (select public.is_active())) or (select public.is_admin())));
create policy "docs: delete own or admin" on storage.objects for delete to authenticated
  using (bucket_id = 'staff-documents' and ((storage.foldername(name))[1] = (select auth.uid())::text or (select public.is_admin())));

-- ---------- Monthly summary: add attendance + leave ----------
drop function if exists public.monthly_summary(date);
create function public.monthly_summary(p_period date)
returns table (
  staff_id uuid, full_name text, job_title text, status text,
  tasks_total bigint, tasks_done bigint, avg_progress numeric,
  hours_logged numeric, log_entries bigint,
  sales_count bigint, sales_total numeric, commission numeric, pending_sales bigint,
  days_present bigint, leave_days bigint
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
    (select count(*) from public.sales x where x.staff_id = p.id and x.status = 'pending' and x.sale_date >= m.s and x.sale_date < m.e),
    (select count(*) from public.attendance a where a.staff_id = p.id and a.check_in is not null and a.work_date >= m.s and a.work_date < m.e),
    (select coalesce(sum(least(l.end_date, m.e - 1) - greatest(l.start_date, m.s) + 1), 0)
       from public.leave_requests l where l.staff_id = p.id and l.status = 'approved' and l.start_date < m.e and l.end_date >= m.s)
  from public.profiles p, m
  where p.role = 'staff' and p.status <> 'pending'
  order by p.full_name;
$$;

-- ---------- Activity log for new tables ----------
create trigger log_leave after insert or update or delete on public.leave_requests
  for each row execute function public.log_activity();
create trigger log_attendance after update or delete on public.attendance
  for each row execute function public.log_activity();
create trigger log_announcements after insert or update or delete on public.announcements
  for each row execute function public.log_activity();
create trigger log_documents after insert or delete on public.documents
  for each row execute function public.log_activity();

-- ---------- Row Level Security ----------
create policy "notif: read own" on public.notifications for select to authenticated
  using (user_id = (select auth.uid()));
create policy "notif: mark own read" on public.notifications for update to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy "notif: delete own" on public.notifications for delete to authenticated
  using (user_id = (select auth.uid()));

create policy "att: read own or admin" on public.attendance for select to authenticated
  using (staff_id = (select auth.uid()) or (select public.is_admin()));
create policy "att: insert own or admin" on public.attendance for insert to authenticated
  with check ((select public.is_admin()) or (staff_id = (select auth.uid()) and (select public.is_active())));
create policy "att: update own or admin" on public.attendance for update to authenticated
  using ((select public.is_admin()) or (staff_id = (select auth.uid()) and (select public.is_active())))
  with check ((select public.is_admin()) or staff_id = (select auth.uid()));
create policy "att: admin delete" on public.attendance for delete to authenticated
  using ((select public.is_admin()));

create policy "leave: read own or admin" on public.leave_requests for select to authenticated
  using (staff_id = (select auth.uid()) or (select public.is_admin()));
create policy "leave: insert own or admin" on public.leave_requests for insert to authenticated
  with check ((select public.is_admin()) or (staff_id = (select auth.uid()) and (select public.is_active())));
create policy "leave: update own or admin" on public.leave_requests for update to authenticated
  using ((select public.is_admin()) or staff_id = (select auth.uid()))
  with check ((select public.is_admin()) or staff_id = (select auth.uid()));
create policy "leave: admin delete" on public.leave_requests for delete to authenticated
  using ((select public.is_admin()));

create policy "ann: active users read" on public.announcements for select to authenticated
  using ((select public.is_active()));
create policy "ann: admin insert" on public.announcements for insert to authenticated
  with check ((select public.is_admin()));
create policy "ann: admin update" on public.announcements for update to authenticated
  using ((select public.is_admin())) with check ((select public.is_admin()));
create policy "ann: admin delete" on public.announcements for delete to authenticated
  using ((select public.is_admin()));

create policy "docs: read own or admin" on public.documents for select to authenticated
  using (staff_id = (select auth.uid()) or (select public.is_admin()));
create policy "docs: add own or admin" on public.documents for insert to authenticated
  with check ((select public.is_admin()) or (staff_id = (select auth.uid()) and (select public.is_active())));
create policy "docs: delete own or admin" on public.documents for delete to authenticated
  using ((select public.is_admin()) or staff_id = (select auth.uid()));

-- ---------- Permissions ----------
revoke all on all tables in schema public from anon;
grant select, insert, update, delete on all tables in schema public to authenticated;
revoke execute on function public.notify(uuid, text, text, text), public.notify_admins(text, text, text),
  public.trg_notify_tasks(), public.trg_notify_sales(), public.trg_notify_payments(), public.trg_notify_leave(),
  public.trg_notify_announcement(), public.attendance_before_write(), public.leave_before_write(),
  public.handle_new_user()
  from public, anon, authenticated;
revoke execute on function public.monthly_summary(date), public.lk_today(), public.fmt_lkr(numeric) from public, anon;
grant execute on function public.monthly_summary(date), public.lk_today(), public.fmt_lkr(numeric) to authenticated;
