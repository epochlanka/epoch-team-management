-- =====================================================================
-- EPOCH Team Management — part 3: partner profit shares
-- Each approved sale is split: every admin (partner) gets their share %
-- (20% each), the company gets the rest (40%). The sales assistant's
-- commission (5% of the sale) is paid out of the company's part.
-- Sales made by an admin earn no commission (the company keeps it).
-- Run AFTER schema.sql and 002_full_features.sql.
-- =====================================================================

-- Partner share % on profiles and on the admin e-mail list
alter table public.profiles add column share_percent numeric(5,2) not null default 0
  check (share_percent between 0 and 100);
alter table public.admin_emails add column share_percent numeric(5,2) not null default 20
  check (share_percent between 0 and 100);

-- Payments: partner share rows next to commission rows
alter table public.payments drop column net_amount;
alter table public.payments
  add column pay_type      text not null default 'commission' check (pay_type in ('commission','share')),
  add column share_percent numeric(5,2) not null default 0,
  add column share_amount  numeric(12,2) not null default 0,
  add column net_amount    numeric(12,2) generated always as (commission_total + share_amount + bonus - deductions) stored;

-- New admins get their share from admin_emails
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_share numeric;
begin
  select a.share_percent into v_share from public.admin_emails a where lower(a.email) = lower(new.email);
  insert into public.profiles (id, email, full_name, phone, role, status, position, share_percent, commission_rate)
  values (new.id, new.email,
          coalesce(new.raw_user_meta_data->>'full_name', ''),
          new.raw_user_meta_data->>'phone',
          case when v_share is not null then 'admin' else 'staff' end,
          case when v_share is not null then 'active' else 'pending' end,
          case when v_share is not null then 'Partner / Administrator' else 'Sales Assistant' end,
          coalesce(v_share, 0),
          case when v_share is not null then 0 else 5 end);
  if v_share is null then
    perform public.notify_admins('New staff sign-up',
      coalesce(nullif(new.raw_user_meta_data->>'full_name', ''), new.email) || ' is waiting for approval', '#/staff');
  end if;
  return new;
end $$;

create or replace function public.sync_admin_email() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  update public.profiles
     set role = 'admin', status = 'active', position = 'Partner / Administrator',
         share_percent = new.share_percent, commission_rate = 0
   where lower(email) = lower(new.email);
  return new;
end $$;

-- Only admins change shares; non-admins have no share; partner shares can't exceed 100%.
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
      or new.share_percent is distinct from old.share_percent) then
      raise exception 'Only an admin can change role, status, position, commission or share';
    end if;
  end if;
  if new.role <> 'admin' then new.share_percent := 0; end if;
  select coalesce(sum(share_percent), 0) into v_others from public.profiles where role = 'admin' and id <> new.id;
  if v_others + new.share_percent > 100 then
    raise exception 'Partner shares would add up to more than 100%%. Other partners already have % %%', v_others;
  end if;
  return new;
end $$;

-- Is a month already paid out? (that staff member's own payment, or any partner share payment)
create or replace function public.month_locked(p_staff uuid, p_day date) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.payments p
                  where p.status = 'paid' and p.period = date_trunc('month', p_day)::date
                    and (p.staff_id = p_staff or p.pay_type = 'share'));
$$;

-- Sales: admin sellers earn no commission; paid months are locked.
create or replace function public.sales_before_write() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_admin boolean := public.is_admin();
begin
  if tg_op in ('UPDATE','DELETE') and public.month_locked(old.staff_id, old.sale_date) then
    raise exception 'This sale is in a month that has already been paid out and cannot be changed';
  end if;
  if tg_op = 'DELETE' then return old; end if;
  if new.status = 'approved' and public.month_locked(new.staff_id, new.sale_date) then
    raise exception 'That month has already been paid out. Record the sale in the current month instead';
  end if;

  if tg_op = 'INSERT' then
    if auth.uid() is not null and not v_admin then
      new.staff_id := auth.uid();
      new.status := 'pending';
      new.review_note := null;
    end if;
  end if;
  if tg_op = 'INSERT' or new.staff_id is distinct from old.staff_id then
    select case when role = 'admin' then 0 else commission_rate end
      into new.commission_rate from public.profiles where id = new.staff_id;
    if new.commission_rate is null then raise exception 'Unknown staff member'; end if;
  end if;

  if new.status = 'pending' then
    new.reviewed_by := null; new.reviewed_at := null;
  elsif tg_op = 'INSERT' or new.status is distinct from old.status then
    new.reviewed_by := auth.uid(); new.reviewed_at := now();
  end if;
  return new;
end $$;

-- Payroll: commission rows for sales assistants + share rows for partners.
create or replace function public.generate_payroll(p_period date) returns integer
language plpgsql security definer set search_path = '' as $$
declare
  v_start date := date_trunc('month', p_period)::date;
  v_end   date := (date_trunc('month', p_period) + interval '1 month')::date;
  v_count int; v_more int;
  v_sales int; v_total numeric;
begin
  if not public.is_admin() then raise exception 'Only admins can generate payroll'; end if;

  -- 1. Sales assistants: commission on their own approved sales
  insert into public.payments (staff_id, period, pay_type, sales_count, sales_total, commission_total, created_by)
  select p.id, v_start, 'commission', count(s.id), coalesce(sum(s.amount), 0), coalesce(sum(s.commission_amount), 0), auth.uid()
    from public.profiles p
    left join public.sales s on s.staff_id = p.id and s.status = 'approved'
                            and s.sale_date >= v_start and s.sale_date < v_end
   where p.role = 'staff'
   group by p.id, p.status
  having p.status = 'active' or count(s.id) > 0
  on conflict (staff_id, period) do update
     set pay_type = 'commission', sales_count = excluded.sales_count,
         sales_total = excluded.sales_total, commission_total = excluded.commission_total,
         share_percent = 0, share_amount = 0
   where public.payments.status = 'pending';
  get diagnostics v_count = row_count;

  -- 2. Partners: their share of ALL approved sales in the month
  select count(*), coalesce(sum(amount), 0) into v_sales, v_total
    from public.sales where status = 'approved' and sale_date >= v_start and sale_date < v_end;
  insert into public.payments (staff_id, period, pay_type, sales_count, sales_total, commission_total,
                               share_percent, share_amount, created_by)
  select p.id, v_start, 'share', v_sales, v_total, 0, p.share_percent,
         round(v_total * p.share_percent / 100, 2), auth.uid()
    from public.profiles p
   where p.role = 'admin' and p.status = 'active' and p.share_percent > 0
  on conflict (staff_id, period) do update
     set pay_type = 'share', sales_count = excluded.sales_count, sales_total = excluded.sales_total,
         commission_total = 0, share_percent = excluded.share_percent, share_amount = excluded.share_amount
   where public.payments.status = 'pending';
  get diagnostics v_more = row_count;
  return v_count + v_more;
end $$;

-- Company split for a month (admins only)
create or replace function public.company_split(p_period date)
returns table (sales_count bigint, sales_total numeric, partner_shares numeric,
               company_gross numeric, commissions numeric, company_keeps numeric)
language sql stable security definer set search_path = '' as $$
  with m as (select date_trunc('month', p_period)::date as s,
                    (date_trunc('month', p_period) + interval '1 month')::date as e),
       x as (select count(*) as n, coalesce(sum(amount), 0) as total, coalesce(sum(commission_amount), 0) as comm
               from public.sales, m where status = 'approved' and sale_date >= m.s and sale_date < m.e),
       sh as (select coalesce(sum(share_percent), 0) as pct from public.profiles
               where role = 'admin' and status = 'active')
  select x.n, x.total, round(x.total * sh.pct / 100, 2), x.total - round(x.total * sh.pct / 100, 2),
         x.comm, x.total - round(x.total * sh.pct / 100, 2) - x.comm
    from x, sh
   where public.is_admin();
$$;

-- Existing admins: 20% share, no commission
update public.profiles set share_percent = 20, commission_rate = 0, position = 'Partner / Administrator'
 where role = 'admin' and share_percent = 0;

revoke execute on function public.month_locked(uuid, date), public.company_split(date) from public, anon;
grant execute on function public.company_split(date) to authenticated;
revoke execute on function public.month_locked(uuid, date) from authenticated;
