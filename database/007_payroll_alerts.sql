-- =====================================================================
-- EPOCH Team Management — part 7: payroll safety + alerts to the team
-- * Paid payments are locked: amounts can't change and the row can't be
--   deleted. To fix a mistake, mark it as unpaid first (everyone is told).
-- * Every payroll action by an admin alerts the other admins; the person
--   being paid hears when their payment is paid or reopened.
-- Run AFTER 006_profile_photos_live_alerts.sql.
-- =====================================================================

-- Tell every active admin except the one doing it (and optionally one more person)
create or replace function public.notify_admins_except(p_except uuid, p_title text, p_body text default null, p_link text default null)
returns void language sql security definer set search_path = '' as $$
  insert into public.notifications (user_id, title, body, link)
  select id, p_title, p_body, p_link from public.profiles
   where role = 'admin' and status = 'active'
     and id is distinct from auth.uid() and id is distinct from p_except;
$$;

-- ---------- Lock paid payments ----------
create or replace function public.payments_before_write() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'DELETE' then
    if old.status = 'paid' then
      raise exception 'This payment is already paid and can''t be deleted. Mark it as unpaid first.';
    end if;
    return old;
  end if;

  if tg_op = 'UPDATE' and old.status = 'paid' and new.status = 'paid' and (
       new.bonus is distinct from old.bonus or new.deductions is distinct from old.deductions
    or new.commission_total is distinct from old.commission_total or new.share_amount is distinct from old.share_amount
    or new.share_percent is distinct from old.share_percent or new.sales_total is distinct from old.sales_total
    or new.sales_count is distinct from old.sales_count or new.staff_id is distinct from old.staff_id
    or new.period is distinct from old.period) then
    raise exception 'This payment is already paid, so its amount is locked. Mark it as unpaid first to change it.';
  end if;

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

drop trigger if exists payments_before_write on public.payments;
create trigger payments_before_write before insert or update or delete on public.payments
  for each row execute function public.payments_before_write();

-- ---------- Alerts ----------
create or replace function public.trg_notify_payments() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  r        public.payments;
  v_actor  text;
  v_who    text;
  v_month  text;
  v_amount text;
begin
  if tg_op = 'DELETE' then r := old; else r := new; end if;
  select coalesce(nullif(full_name, ''), email) into v_who from public.profiles where id = r.staff_id;
  v_actor  := coalesce((select nullif(full_name, '') from public.profiles where id = auth.uid()), 'An admin');
  v_month  := to_char(r.period, 'FMMonth YYYY');
  v_amount := public.fmt_lkr(r.net_amount);

  -- Paid (new row already paid, or pending -> paid)
  if tg_op <> 'DELETE' and new.status = 'paid' and (tg_op = 'INSERT' or old.status <> 'paid') then
    perform public.notify(new.staff_id, 'Payment sent',
      v_amount || ' for ' || v_month || coalesce(' · ref ' || new.reference, ''), '#/payments');
    if auth.uid() is not null then
      perform public.notify_admins_except(new.staff_id, 'Payment marked paid',
        v_actor || ' paid ' || v_who || ' ' || v_amount || ' for ' || v_month || coalesce(' · ref ' || new.reference, ''), '#/payroll');
    end if;
    return null;
  end if;

  if auth.uid() is null then return null; end if;  -- system jobs (payroll recalculation) stay quiet

  if tg_op = 'DELETE' then
    perform public.notify_admins_except(null, 'Payroll row deleted',
      v_actor || ' deleted ' || v_who || '''s ' || v_month || ' payroll (' || v_amount || ')', '#/payroll');

  elsif tg_op = 'UPDATE' and old.status = 'paid' and new.status <> 'paid' then
    perform public.notify(new.staff_id, 'Payment reopened',
      'Your ' || v_month || ' payment was marked as unpaid again. The amount may change.', '#/payments');
    perform public.notify_admins_except(new.staff_id, 'Payment marked unpaid',
      v_actor || ' marked ' || v_who || '''s ' || v_month || ' pay (' || public.fmt_lkr(old.net_amount) || ') as unpaid', '#/payroll');

  elsif tg_op = 'UPDATE' and new.status = 'paid' and (
        new.reference is distinct from old.reference or new.paid_on is distinct from old.paid_on
     or new.notes is distinct from old.notes) then
    perform public.notify_admins_except(null, 'Paid payment edited',
      v_actor || ' changed the payment details of ' || v_who || '''s ' || v_month || ' pay' ||
      coalesce(' · ref ' || new.reference, ''), '#/payroll');

  elsif tg_op = 'UPDATE' and (new.bonus is distinct from old.bonus or new.deductions is distinct from old.deductions) then
    perform public.notify_admins_except(null, 'Payroll changed',
      v_actor || ' changed ' || v_who || '''s ' || v_month || ' pay: bonus ' || public.fmt_lkr(new.bonus) ||
      ', deductions ' || public.fmt_lkr(new.deductions) || ' → net ' || v_amount, '#/payroll');
  end if;
  return null;
end $$;

drop trigger if exists notify_payments on public.payments;
create trigger notify_payments after insert or update or delete on public.payments
  for each row execute function public.trg_notify_payments();

revoke execute on function public.notify_admins_except(uuid, text, text, text), public.payments_before_write(),
  public.trg_notify_payments() from public, anon, authenticated;
