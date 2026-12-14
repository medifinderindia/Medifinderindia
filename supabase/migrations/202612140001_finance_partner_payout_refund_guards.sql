-- Finance hardening: database-enforced partner payout references and manual refund evidence.
-- This migration does not initiate transfers or refunds.

create or replace function public.guard_partner_payout_finance()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_status text;
  v_ref text;
begin
  if tg_table_name = 'admin_payout_requests' then
    if not private.admin_can('finance.write') then
      raise exception 'Finance admin permission required';
    end if;
    if (to_jsonb(new) - array['request_status','status','txn_ref','notes','processed_at'])
       is distinct from (to_jsonb(old) - array['request_status','status','txn_ref','notes','processed_at']) then
      raise exception 'Rider payout financial details are immutable';
    end if;
    v_status := lower(btrim(coalesce(new.request_status,new.status,'')));
    v_ref := btrim(coalesce(new.txn_ref,''));
    if v_status not in ('pending','requested','processing','on_hold','completed','paid','failed') then
      raise exception 'Invalid rider payout status';
    end if;
    if lower(coalesce(old.request_status,old.status,'')) in ('completed','paid') and
       (new.request_status is distinct from old.request_status or new.status is distinct from old.status or new.txn_ref is distinct from old.txn_ref) then
      raise exception 'Completed rider payouts are immutable';
    end if;
    if v_status in ('completed','paid') then
      if length(v_ref) < 4 or length(v_ref) > 128 then
        raise exception 'A valid 4–128 character bank/UPI transfer reference is required';
      end if;
      if exists (select 1 from public.admin_payout_requests p
                 where p.id <> new.id and lower(btrim(coalesce(p.txn_ref,''))) = lower(v_ref)) then
        raise exception 'Transfer reference already used by another rider payout';
      end if;
      new.txn_ref := v_ref;
      new.processed_at := coalesce(new.processed_at, now());
    elsif new.txn_ref is distinct from old.txn_ref then
      raise exception 'Transfer reference can only be recorded when payout is completed';
    end if;
    return new;
  elsif tg_table_name = 'nurse_payouts' then
    if not private.admin_can('finance.write') then
      raise exception 'Finance admin permission required';
    end if;
    if (to_jsonb(new) - array['status','txn_ref','admin_note','processed_at'])
       is distinct from (to_jsonb(old) - array['status','txn_ref','admin_note','processed_at']) then
      raise exception 'Nurse payout financial details are immutable';
    end if;
    v_status := lower(btrim(coalesce(new.status,'')));
    v_ref := btrim(coalesce(new.txn_ref,''));
    if v_status not in ('requested','pending','processing','on_hold','paid','completed','failed') then
      raise exception 'Invalid nurse payout status';
    end if;
    if lower(coalesce(old.status,'')) in ('paid','completed') and
       (new.status is distinct from old.status or new.txn_ref is distinct from old.txn_ref) then
      raise exception 'Completed nurse payouts are immutable';
    end if;
    if v_status in ('paid','completed') then
      if length(v_ref) < 4 or length(v_ref) > 128 then
        raise exception 'A valid 4–128 character bank/UPI transfer reference is required';
      end if;
      if exists (select 1 from public.nurse_payouts p
                 where p.id <> new.id and lower(btrim(coalesce(p.txn_ref,''))) = lower(v_ref)) then
        raise exception 'Transfer reference already used by another nurse payout';
      end if;
      new.txn_ref := v_ref;
      new.processed_at := coalesce(new.processed_at, now());
    elsif new.txn_ref is distinct from old.txn_ref then
      raise exception 'Transfer reference can only be recorded when payout is completed';
    end if;
    return new;
  elsif tg_table_name = 'collector_earnings' then
    if not private.admin_can('finance.write') then
      raise exception 'Finance admin permission required';
    end if;
    if (to_jsonb(new) - array['status','txn_ref','admin_note','settled_at'])
       is distinct from (to_jsonb(old) - array['status','txn_ref','admin_note','settled_at']) then
      raise exception 'Collector earning financial details are immutable';
    end if;
    v_status := lower(btrim(coalesce(new.status,'')));
    v_ref := btrim(coalesce(new.txn_ref,''));
    if v_status not in ('pending','requested','processing','on_hold','paid','settled','completed','failed') then
      raise exception 'Invalid collector payout status';
    end if;
    if lower(coalesce(old.status,'')) in ('paid','settled','completed') and
       (new.status is distinct from old.status or new.txn_ref is distinct from old.txn_ref) then
      raise exception 'Completed collector payouts are immutable';
    end if;
    if v_status in ('paid','settled','completed') then
      if length(v_ref) < 4 or length(v_ref) > 128 then
        raise exception 'A valid 4–128 character bank/UPI transfer reference is required';
      end if;
      if exists (select 1 from public.collector_earnings p
                 where p.id <> new.id and lower(btrim(coalesce(p.txn_ref,''))) = lower(v_ref)) then
        raise exception 'Transfer reference already used by another collector payout';
      end if;
      new.txn_ref := v_ref;
      new.settled_at := coalesce(new.settled_at, now());
    elsif new.txn_ref is distinct from old.txn_ref then
      raise exception 'Transfer reference can only be recorded when payout is completed';
    end if;
    return new;
  elsif tg_table_name = 'merchant_payouts' then
    if not private.admin_can('finance.write') then
      raise exception 'Finance admin permission required';
    end if;
    if (to_jsonb(new) - array['status','paid_at','txn_ref','admin_note'])
       is distinct from (to_jsonb(old) - array['status','paid_at','txn_ref','admin_note']) then
      raise exception 'Merchant payout financial details are immutable';
    end if;
    v_status := lower(btrim(coalesce(new.status,'')));
    v_ref := btrim(coalesce(new.txn_ref,''));
    if v_status not in ('pending','processing','paid','failed','on hold') then
      raise exception 'Invalid merchant payout status';
    end if;
    if lower(btrim(coalesce(old.status,''))) = 'paid'
       and (new.status is distinct from old.status or new.txn_ref is distinct from old.txn_ref) then
      raise exception 'Completed merchant payouts are immutable';
    end if;
    if v_status = 'paid' then
      if length(v_ref) < 4 or length(v_ref) > 128 then
        raise exception 'A valid 4–128 character bank/UPI transfer reference is required';
      end if;
      if exists (select 1 from public.merchant_payouts p
                 where p.id <> new.id and lower(btrim(coalesce(p.txn_ref,''))) = lower(v_ref)) then
        raise exception 'Transfer reference already used by another merchant payout';
      end if;
      new.txn_ref := v_ref;
      new.paid_at := coalesce(new.paid_at, now());
    elsif new.txn_ref is distinct from old.txn_ref then
      raise exception 'Transfer reference can only be recorded when payout is paid';
    end if;
    return new;
  elsif tg_table_name = 'ambulance_bookings' then
    if new.settlement_status is not distinct from old.settlement_status
       and new.settlement_txn_ref is not distinct from old.settlement_txn_ref
       and new.settlement_note is not distinct from old.settlement_note
       and new.settled_at is not distinct from old.settled_at then
      return new;
    end if;
    if not private.admin_can('finance.write') then
      raise exception 'Finance admin permission required';
    end if;
    v_status := lower(btrim(coalesce(new.settlement_status,'')));
    v_ref := btrim(coalesce(new.settlement_txn_ref,''));
    if v_status not in ('processing','settled','paid','failed','on_hold') then
      raise exception 'Invalid ambulance settlement status';
    end if;
    if lower(coalesce(old.settlement_status,'')) in ('settled','paid') and
       (new.settlement_status is distinct from old.settlement_status or new.settlement_txn_ref is distinct from old.settlement_txn_ref) then
      raise exception 'Completed ambulance settlements are immutable';
    end if;
    if v_status in ('settled','paid') then
      if length(v_ref) < 4 or length(v_ref) > 128 then
        raise exception 'A valid 4–128 character bank/UPI transfer reference is required';
      end if;
      if exists (select 1 from public.ambulance_bookings p
                 where p.id <> new.id and lower(btrim(coalesce(p.settlement_txn_ref,''))) = lower(v_ref)) then
        raise exception 'Transfer reference already used by another ambulance settlement';
      end if;
      new.settlement_txn_ref := v_ref;
      new.settlement_status := 'settled';
      new.settled_at := coalesce(new.settled_at, now());
    elsif new.settlement_txn_ref is distinct from old.settlement_txn_ref then
      raise exception 'Transfer reference can only be recorded when settlement is completed';
    end if;
    return new;
  end if;
  return new;
end;
$$;

drop trigger if exists trg_guard_rider_payout_finance on public.admin_payout_requests;
create trigger trg_guard_rider_payout_finance
before update on public.admin_payout_requests
for each row execute function public.guard_partner_payout_finance();

drop trigger if exists trg_guard_nurse_payout_finance on public.nurse_payouts;
create trigger trg_guard_nurse_payout_finance
before update on public.nurse_payouts
for each row execute function public.guard_partner_payout_finance();

drop trigger if exists trg_guard_merchant_payout_finance on public.merchant_payouts;
create trigger trg_guard_merchant_payout_finance
before update on public.merchant_payouts
for each row execute function public.guard_partner_payout_finance();

drop trigger if exists trg_guard_collector_payout_finance on public.collector_earnings;
create trigger trg_guard_collector_payout_finance
before update on public.collector_earnings
for each row execute function public.guard_partner_payout_finance();

drop trigger if exists z_guard_ambulance_settlement_finance on public.ambulance_bookings;
create trigger z_guard_ambulance_settlement_finance
before update on public.ambulance_bookings
for each row execute function public.guard_partner_payout_finance();

create unique index if not exists uq_nurse_payout_txn_ref
  on public.nurse_payouts (lower(btrim(txn_ref)))
  where nullif(btrim(txn_ref),'') is not null;
create unique index if not exists uq_collector_earning_txn_ref
  on public.collector_earnings (lower(btrim(txn_ref)))
  where nullif(btrim(txn_ref),'') is not null;
create unique index if not exists uq_ambulance_settlement_txn_ref
  on public.ambulance_bookings (lower(btrim(settlement_txn_ref)))
  where nullif(btrim(settlement_txn_ref),'') is not null;
create unique index if not exists uq_rider_payout_request_txn_ref
  on public.admin_payout_requests (lower(btrim(txn_ref)))
  where nullif(btrim(txn_ref),'') is not null;
create unique index if not exists uq_merchant_payout_txn_ref
  on public.merchant_payouts (lower(btrim(txn_ref)))
  where nullif(btrim(txn_ref),'') is not null;

create unique index if not exists uq_order_refund_reference
  on public.order_refund_requests (lower(btrim(refund_reference)))
  where nullif(btrim(refund_reference),'') is not null;

create or replace function public.guard_order_refund_request_update()
returns trigger
language plpgsql
set search_path = 'public', 'pg_temp'
as $function$
begin
  if not (select public.admin_can('finance.write')) then
    raise exception 'Admin access required';
  end if;

  if new.order_id is distinct from old.order_id
     or new.order_uuid is distinct from old.order_uuid
     or new.customer_id is distinct from old.customer_id
     or new.customer_email is distinct from old.customer_email
     or new.paid_amount is distinct from old.paid_amount
     or new.refund_amount is distinct from old.refund_amount
     or new.payment_method is distinct from old.payment_method
     or new.gateway_draft_id is distinct from old.gateway_draft_id
     or new.gateway_order_id is distinct from old.gateway_order_id
     or new.gateway_payment_reference is distinct from old.gateway_payment_reference
     or new.amount_source is distinct from old.amount_source then
    raise exception 'Refund financial details are immutable';
  end if;

  if old.status = 'refunded' and
     (new.status is distinct from old.status or new.refund_reference is distinct from old.refund_reference) then
    raise exception 'Completed refund records are immutable';
  end if;

  if new.refund_reference is distinct from old.refund_reference and new.status <> 'refunded' then
    raise exception 'Refund reference may only be recorded when confirming a completed manual refund';
  end if;

  if new.status is distinct from old.status then
    if (old.status = 'pending_admin_review' and new.status not in ('approved','rejected','needs_manual_review'))
       or (old.status = 'needs_manual_review' and new.status not in ('approved','rejected'))
       or (old.status = 'approved' and new.status not in ('refund_processing','rejected'))
       or (old.status = 'refund_processing' and new.status not in ('refunded','needs_manual_review'))
       or old.status in ('refunded','rejected') then
      raise exception 'Invalid refund status transition: % -> %', old.status, new.status;
    end if;

    if new.status = 'refunded' then
      if length(btrim(coalesce(new.refund_reference,''))) < 4 or length(btrim(coalesce(new.refund_reference,''))) > 128 then
        raise exception 'A valid 4–128 character bank/UPI refund reference is required';
      end if;
      if new.refund_amount <= 0 or new.refund_amount > new.paid_amount then
        raise exception 'Refund amount must be greater than zero and cannot exceed the verified paid amount';
      end if;
      if exists (select 1 from public.order_refund_requests r
                 where r.id <> new.id and lower(btrim(coalesce(r.refund_reference,''))) = lower(btrim(new.refund_reference))) then
        raise exception 'Refund reference already recorded on another refund';
      end if;
      new.refund_reference := btrim(new.refund_reference);
      new.refunded_at := now();
      new.processed_by := auth.uid();
      new.processed_at := now();
    elsif new.status in ('approved','rejected','needs_manual_review') then
      new.reviewed_by := auth.uid();
      new.reviewed_at := now();
    elsif new.status = 'refund_processing' then
      new.processed_by := auth.uid();
      new.processed_at := now();
    end if;
  end if;

  new.updated_at := now();
  return new;
end;
$function$;
