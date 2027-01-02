create or replace function public.mf_sync_chamber_booking_settlement()
returns trigger language plpgsql security definer set search_path to ''
as $function$
declare v_commission numeric(12,2); v_share numeric(12,2); v_direction text;
begin
  if new.status='completed' and new.payment_status='paid' then
    if new.chamber_id is null or coalesce(new.payment_method,'') not in ('online','pay_at_chamber') then
      return new;
    end if;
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