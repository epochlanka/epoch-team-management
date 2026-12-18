-- =====================================================================
-- EPOCH Team Management — part 11: wording — "remaining" instead of "owed"
-- Same rules as part 10; only the messages change.
-- Run AFTER 010_client_payments.sql.
-- =====================================================================

-- Receipts: no overpaying, not for rejected sales
create or replace function public.sale_receipts_before_insert() returns trigger
language plpgsql security definer set search_path = '' as $$
declare s public.sales;
begin
  select * into s from public.sales where id = new.sale_id for update;
  if s.id is null then raise exception 'Sale not found'; end if;
  if s.status = 'rejected' then raise exception 'This sale was rejected, so no payment can be recorded for it'; end if;
  if new.amount > s.balance then
    raise exception 'That''s more than the % remaining for this sale', public.fmt_lkr(s.balance);
  end if;
  new.recorded_by := auth.uid();
  new.created_at := now();
  return new;
end $$;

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
              case when s.balance > 0 then ' · ' || public.fmt_lkr(s.balance) || ' remaining' else ' · fully paid ✅' end;
    perform public.notify(s.staff_id, 'Payment received', v_body, '#/sales');
    perform public.notify_admins_except(s.staff_id, 'Payment received', v_body, '#/owed');
  else
    perform public.notify_admins_except(null, 'Client payment removed',
      coalesce((select nullif(full_name, '') from public.profiles where id = auth.uid()), 'An admin') ||
      ' removed ' || s.client_name || '''s payment of ' || public.fmt_lkr(r.amount) || ' · ' || public.fmt_lkr(s.balance) || ' now remaining', '#/owed');
  end if;
  return null;
end $$;

