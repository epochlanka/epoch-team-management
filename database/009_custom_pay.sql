-- =====================================================================
-- EPOCH Team Management — part 9: admins decide the pay
-- * amount_override: an admin can type the pay for any payroll row; it
--   replaces the calculated commission / share (bonus and deductions still apply).
-- * pay_type 'other': admins can add a payment by hand (e.g. a salary).
-- * Partner shares can be changed or set to 0%; recalculating then drops
--   the share row of a partner who no longer has a share.
-- Run AFTER 008_team_chat.sql.
-- =====================================================================

alter table public.payments add column amount_override numeric(12,2) check (amount_override >= 0);
alter table public.payments drop column net_amount;
alter table public.payments add column net_amount numeric(12,2)
  generated always as (coalesce(amount_override, commission_total + share_amount) + bonus - deductions) stored;
alter table public.payments drop constraint if exists payments_pay_type_check;
alter table public.payments add constraint payments_pay_type_check check (pay_type in ('commission', 'share', 'other'));

-- Paid payments stay locked (now including the set amount)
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
    or new.amount_override is distinct from old.amount_override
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

-- Alerts: also for hand-added payments and changed amounts; quiet during recalculation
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

  if tg_op <> 'DELETE' and new.status = 'paid' and (tg_op = 'INSERT' or old.status <> 'paid') then
    perform public.notify(new.staff_id, 'Payment sent',
      v_amount || ' for ' || v_month || coalesce(' · ref ' || new.reference, ''), '#/payments');
    if auth.uid() is not null then
      perform public.notify_admins_except(new.staff_id, 'Payment marked paid',
        v_actor || ' paid ' || v_who || ' ' || v_amount || ' for ' || v_month || coalesce(' · ref ' || new.reference, ''), '#/payroll');
    end if;
    return null;
  end if;

  if auth.uid() is null or current_setting('epoch.payroll_recalc', true) = 'on' then return null; end if;

  if tg_op = 'INSERT' and new.pay_type = 'other' then
    perform public.notify_admins_except(null, 'Payment added',
      v_actor || ' added a ' || v_month || ' payment of ' || v_amount || ' for ' || v_who, '#/payroll');

  elsif tg_op = 'DELETE' then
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

  elsif tg_op = 'UPDATE' and (new.bonus is distinct from old.bonus or new.deductions is distinct from old.deductions
                              or new.amount_override is distinct from old.amount_override) then
    perform public.notify_admins_except(null, 'Payroll changed',
      v_actor || ' changed ' || v_who || '''s ' || v_month || ' pay' ||
      case when new.amount_override is distinct from old.amount_override then
        case when new.amount_override is null then ': back to the calculated amount'
             else ': amount set to ' || public.fmt_lkr(new.amount_override) end
      else '' end ||
      case when new.bonus is distinct from old.bonus or new.deductions is distinct from old.deductions then
        ', bonus ' || public.fmt_lkr(new.bonus) || ', deductions ' || public.fmt_lkr(new.deductions) else '' end ||
      ' → net ' || v_amount, '#/payroll');
  end if;
  return null;
end $$;

-- Payroll: keeps hand-set amounts and hand-added payments; drops shares that were removed
create or replace function public.generate_payroll(p_period date) returns integer
language plpgsql security definer set search_path = '' as $$
declare
  v_start date := date_trunc('month', p_period)::date;
  v_end   date := (date_trunc('month', p_period) + interval '1 month')::date;
  v_count int; v_more int;
  v_sales int; v_total numeric;
begin
  if not public.is_admin() then raise exception 'Only admins can generate payroll'; end if;
  perform set_config('epoch.payroll_recalc', 'on', true);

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
     set pay_type = case when public.payments.pay_type = 'other' then 'other' else 'commission' end,
         sales_count = excluded.sales_count, sales_total = excluded.sales_total,
         commission_total = excluded.commission_total, share_percent = 0, share_amount = 0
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
     set pay_type = case when public.payments.pay_type = 'other' then 'other' else 'share' end,
         sales_count = excluded.sales_count, sales_total = excluded.sales_total,
         commission_total = 0, share_percent = excluded.share_percent, share_amount = excluded.share_amount
   where public.payments.status = 'pending';
  get diagnostics v_more = row_count;

  -- 3. Partners whose share was removed: zero their unpaid share, and drop the row if nothing else is on it
  update public.payments pay
     set share_percent = 0, share_amount = 0
    from public.profiles p
   where pay.staff_id = p.id and pay.period = v_start and pay.status = 'pending' and pay.pay_type = 'share'
     and (p.role <> 'admin' or p.status <> 'active' or p.share_percent = 0);
  delete from public.payments
   where period = v_start and status = 'pending' and pay_type = 'share' and share_amount = 0
     and amount_override is null and bonus = 0 and deductions = 0 and coalesce(notes, '') = '';

  return v_count + v_more;
end $$;
