
create table if not exists public.chamber_booking_settlements (
  id uuid primary key default gen_random_uuid(),
  booking_id uuid not null unique references public.doctor_bookings(id) on delete restrict,
  chamber_id uuid not null references public.chambers(id) on delete restrict,
  gross_amount numeric(12,2) not null check (gross_amount >= 0),
  commission_rate numeric(5,2) not null default 7.00 check (commission_rate = 7.00),
  commission_amount numeric(12,2) not null check (commission_amount >= 0),
  chamber_share_amount numeric(12,2) not null check (chamber_share_amount >= 0),
  payment_method text not null check (payment_method in ('online','pay_at_chamber')),
  settlement_direction text not null check (settlement_direction in ('pay_chamber','collect_commission')),
  settlement_status text not null default 'pending' check (settlement_status in ('pending','processing','paid','received','reversed','adjustment_required')),
  payout_reference text,
  admin_note text,
  processed_by uuid,
  processed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists chamber_booking_settlements_chamber_idx on public.chamber_booking_settlements(chamber_id,created_at desc);
create index if not exists chamber_booking_settlements_status_idx on public.chamber_booking_settlements(settlement_status,created_at desc);
alter table public.chamber_booking_settlements enable row level security;
drop policy if exists chamber_settlements_admin_read on public.chamber_booking_settlements;
create policy chamber_settlements_admin_read on public.chamber_booking_settlements for select to authenticated using (private.mf_is_active_admin());
drop policy if exists chamber_settlements_owner_read on public.chamber_booking_settlements;
create policy chamber_settlements_owner_read on public.chamber_booking_settlements for select to authenticated using (exists(select 1 from public.chambers c where c.id=chamber_booking_settlements.chamber_id and c.owner_user_id=(select auth.uid())));

create or replace function public.mf_sync_chamber_booking_settlement()
returns trigger language plpgsql security definer set search_path to ''
as $function$
declare v_commission numeric(12,2); v_share numeric(12,2); v_direction text;
begin
  if new.status='completed' and new.payment_status='paid' then
    v_commission:=round(coalesce(new.consultation_fee,0)*0.07,2);
    v_share:=round(coalesce(new.consultation_fee,0)-v_commission,2);
    v_direction:=case when new.payment_method='online' then 'pay_chamber' else 'collect_commission' end;
    insert into public.chamber_booking_settlements(booking_id,chamber_id,gross_amount,commission_rate,commission_amount,chamber_share_amount,payment_method,settlement_direction,settlement_status)
    values(new.id,new.chamber_id,round(coalesce(new.consultation_fee,0),2),7.00,v_commission,v_share,new.payment_method,v_direction,'pending')
    on conflict(booking_id) do update set
      chamber_id=excluded.chamber_id,gross_amount=excluded.gross_amount,commission_rate=7.00,
      commission_amount=excluded.commission_amount,chamber_share_amount=excluded.chamber_share_amount,
      payment_method=excluded.payment_method,settlement_direction=excluded.settlement_direction,
      settlement_status=case when public.chamber_booking_settlements.settlement_status in ('pending','reversed','adjustment_required') then 'pending' else public.chamber_booking_settlements.settlement_status end,
      updated_at=now()
    where public.chamber_booking_settlements.settlement_status not in ('paid','received');
  elsif new.payment_status='refunded' or new.status in ('cancelled','no_show') then
    update public.chamber_booking_settlements
       set settlement_status=case when settlement_status in ('paid','received') then 'adjustment_required' else 'reversed' end,
           admin_note=coalesce(admin_note,'')||case when coalesce(admin_note,'')='' then '' else E'\n' end||
             'Booking status/payment changed to '||coalesce(new.status,'')||'/'||coalesce(new.payment_status,''),
           updated_at=now()
     where booking_id=new.id and settlement_status not in ('reversed','adjustment_required');
  end if;
  return new;
end;
$function$;
drop trigger if exists trg_mf_chamber_booking_settlement on public.doctor_bookings;
create trigger trg_mf_chamber_booking_settlement after insert or update of status,payment_status,consultation_fee,payment_method,chamber_id on public.doctor_bookings for each row execute function public.mf_sync_chamber_booking_settlement();

create or replace function public.mf_admin_update_chamber_settlement(p_settlement_id uuid,p_status text,p_reference text default null,p_note text default null)
returns public.chamber_booking_settlements language plpgsql security definer set search_path to ''
as $function$
declare v_row public.chamber_booking_settlements%rowtype; v_status text:=lower(btrim(coalesce(p_status,''))); v_ref text:=nullif(btrim(coalesce(p_reference,'')),'');
begin
  if auth.uid() is null or not private.mf_is_active_admin() then raise exception 'Admin access required' using errcode='42501'; end if;
  if v_status not in ('processing','paid','received','reversed','adjustment_required') then raise exception 'Invalid settlement action' using errcode='22023'; end if;
  select * into v_row from public.chamber_booking_settlements where id=p_settlement_id for update;
  if not found then raise exception 'Chamber settlement not found' using errcode='P0002'; end if;
  if v_row.settlement_direction='pay_chamber' and v_status='received' then raise exception 'This booking is payable to the chamber; use Paid after transfer.' using errcode='22023'; end if;
  if v_row.settlement_direction='collect_commission' and v_status='paid' then raise exception 'This booking commission is due to Medifinder India; use Received after collection.' using errcode='22023'; end if;
  if v_status in ('paid','received') and length(coalesce(v_ref,''))<4 then raise exception 'Enter a bank/UPI transaction reference of at least 4 characters.' using errcode='22023'; end if;
  update public.chamber_booking_settlements set settlement_status=v_status,payout_reference=coalesce(v_ref,payout_reference),
    admin_note=coalesce(nullif(btrim(coalesce(p_note,'')),''),admin_note),
    processed_by=case when v_status in ('paid','received') then auth.uid() else processed_by end,
    processed_at=case when v_status in ('paid','received') then now() else processed_at end,updated_at=now()
  where id=p_settlement_id returning * into v_row;
  return v_row;
end;
$function$;
revoke all on function public.mf_sync_chamber_booking_settlement() from public,anon,authenticated;
revoke all on function public.mf_admin_update_chamber_settlement(uuid,text,text,text) from public,anon;
grant execute on function public.mf_admin_update_chamber_settlement(uuid,text,text,text) to authenticated;

insert into public.chamber_booking_settlements(booking_id,chamber_id,gross_amount,commission_rate,commission_amount,chamber_share_amount,payment_method,settlement_direction,settlement_status)
select b.id,b.chamber_id,round(coalesce(b.consultation_fee,0),2),7.00,round(coalesce(b.consultation_fee,0)*0.07,2),round(coalesce(b.consultation_fee,0)*0.93,2),b.payment_method,
case when b.payment_method='online' then 'pay_chamber' else 'collect_commission' end,'pending'
from public.doctor_bookings b where b.status='completed' and b.payment_status='paid' and b.chamber_id is not null
on conflict(booking_id) do nothing;
