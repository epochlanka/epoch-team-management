-- =====================================================================
-- EPOCH Team Management — part 10: money received from clients
-- * sale_receipts: each payment a client makes towards a sale (date, amount, how).
-- * sales.amount_received / sales.balance are kept up to date automatically.
-- * Only admins record or remove client payments; staff see what their clients still owe.
-- * Receiving money is allowed even for a month already paid out (it doesn't change pay).
-- Run AFTER 009_custom_pay.sql.
-- =====================================================================

alter table public.sales add column amount_received numeric(12,2) not null default 0;
alter table public.sales add constraint sales_received_not_more_than_amount check (amount_received <= amount);
alter table public.sales add column balance numeric(12,2) generated always as (amount - amount_received) stored;

create table public.sale_receipts (
  id          uuid primary key default gen_random_uuid(),
  sale_id     uuid not null references public.sales(id) on delete cascade,
  amount      numeric(12,2) not null check (amount > 0),
  received_on date not null default current_date,
  method      text check (method in ('cash', 'bank', 'cheque', 'card', 'other')),
  note        text,
  recorded_by uuid references public.profiles(id) on delete set null default auth.uid(),
  created_at  timestamptz not null default now()
);
create index on public.sale_receipts (sale_id);
create index on public.sale_receipts (recorded_by);
alter table public.sale_receipts enable row level security;

create policy "receipts: admins, or the seller" on public.sale_receipts for select to authenticated
  using ((select public.is_admin()) or exists (select 1 from public.sales s where s.id = sale_id and s.staff_id = (select auth.uid())));
create policy "receipts: admins add" on public.sale_receipts for insert to authenticated
  with check ((select public.is_admin()));
create policy "receipts: admins remove" on public.sale_receipts for delete to authenticated
  using ((select public.is_admin()));
revoke all on public.sale_receipts from anon;
grant select, insert, delete on public.sale_receipts to authenticated;

-- Sales: amount_received can only change through receipts
create or replace function public.sales_before_write() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_admin boolean := public.is_admin();
begin
  if tg_op = 'UPDATE' and current_setting('epoch.receipt_sync', true) = 'on' then
    return new;   -- only the received total is being updated
  end if;
  if tg_op = 'INSERT' then new.amount_received := 0;
  elsif tg_op = 'UPDATE' then new.amount_received := old.amount_received;
  end if;

  if tg_op in ('UPDATE','DELETE') and public.month_locked(old.staff_id, old.sale_date) then
    raise exception 'This sale is in a month that has already been paid out and cannot be changed';
  end if;
  if tg_op = 'DELETE' then return old; end if;
  if new.status = 'approved' and public.month_locked(new.staff_id, new.sale_date) then
    raise exception 'That month has already been paid out. Record the sale in the current month instead';
  end if;
  if tg_op = 'UPDATE' and new.amount < new.amount_received then
    raise exception 'The client has already paid % for this sale, so the amount can''t be less than that', public.fmt_lkr(new.amount_received);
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

-- Receipts: no overpaying, not for rejected sales
create or replace function public.sale_receipts_before_insert() returns trigger
language plpgsql security definer set search_path = '' as $$
declare s public.sales;
begin
  select * into s from public.sales where id = new.sale_id for update;
  if s.id is null then raise exception 'Sale not found'; end if;
  if s.status = 'rejected' then raise exception 'This sale was rejected, so no payment can be recorded for it'; end if;
  if new.amount > s.balance then
    raise exception 'That''s more than the % still owed for this sale', public.fmt_lkr(s.balance);
  end if;
  new.recorded_by := auth.uid();
  new.created_at := now();
  return new;
end $$;
create trigger sale_receipts_before_insert before insert on public.sale_receipts
  for each row execute function public.sale_receipts_before_insert();

-- Keep the sale's received total in step, and tell people
create or replace function public.sale_receipts_after() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  r      public.sale_receipts;
  s      public.sales;
  v_body text;
begin
  if tg_op = 'DELETE' then r := old; else r := new; end if;
  perform set_config('epoch.receipt_sync', 'on', true);
  update public.sales
     set amount_received = (select coalesce(sum(amount), 0) from public.sale_receipts where sale_id = r.sale_id)
   where id = r.sale_id
  returning * into s;
  perform set_config('epoch.receipt_sync', 'off', true);
  if s.id is null or auth.uid() is null then return null; end if;

  if tg_op = 'INSERT' then
    v_body := s.client_name || ' paid ' || public.fmt_lkr(r.amount) || ' for ' || s.product ||
              case when s.balance > 0 then ' · ' || public.fmt_lkr(s.balance) || ' still owed' else ' · fully paid ✅' end;
    perform public.notify(s.staff_id, 'Payment received', v_body, '#/sales');
    perform public.notify_admins_except(s.staff_id, 'Payment received', v_body, '#/owed');
  else
    perform public.notify_admins_except(null, 'Client payment removed',
      coalesce((select nullif(full_name, '') from public.profiles where id = auth.uid()), 'An admin') ||
      ' removed ' || s.client_name || '''s payment of ' || public.fmt_lkr(r.amount) || ' · ' || public.fmt_lkr(s.balance) || ' now owed', '#/owed');
  end if;
  return null;
end $$;
create trigger sale_receipts_after after insert or delete on public.sale_receipts
  for each row execute function public.sale_receipts_after();

revoke execute on function public.sale_receipts_before_insert(), public.sale_receipts_after() from public, anon, authenticated;
