-- Merchant partners also remit cash collected from delivered medicine COD orders.
alter table public.partner_cod_remittances
  drop constraint if exists partner_cod_remittances_service_type_check;
alter table public.partner_cod_remittances
  add constraint partner_cod_remittances_service_type_check
  check (service_type in ('rider_order','merchant_order','nurse_booking','ambulance_booking','lab_booking'));

create or replace function public.guard_partner_cod_remittance()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_owner uuid;
  v_partner_id text;
  v_partner_name text;
  v_amount numeric(12,2);
  v_method text;
  v_booking_status text;
begin
  if tg_op = 'INSERT' then
    if v_uid is null or new.partner_auth_user_id is distinct from v_uid then
      raise exception 'Partner session does not match this COD collection';
    end if;

    if new.service_type = 'merchant_order' then
      select m.auth_user_id, m.id::text, coalesce(m.shop_name,m.merchant_name,'Merchant'),
             coalesce(nullif(o.total_amount,0),nullif(o.total,0),nullif(o.final_amount,0),0)::numeric,
             lower(coalesce(nullif(o.payment_mode,''),o.payment_method,'')), lower(coalesce(o.status,''))
        into v_owner,v_partner_id,v_partner_name,v_amount,v_method,v_booking_status
        from public.orders o join public.merchants m on m.id=o.merchant_id
       where o.id=new.booking_id;
    elsif new.service_type = 'rider_order' then
      select r.auth_user_id, r.id::text, coalesce(r.full_name,r.name,'Rider'),
             coalesce(nullif(o.total_amount,0),nullif(o.total,0),nullif(o.final_amount,0),0)::numeric,
             lower(coalesce(nullif(o.payment_mode,''),o.payment_method,'')), lower(coalesce(o.status,''))
        into v_owner,v_partner_id,v_partner_name,v_amount,v_method,v_booking_status
        from public.orders o join public.riders r on r.id=o.rider_id
       where o.id=new.booking_id;
    elsif new.service_type = 'nurse_booking' then
      select n.auth_user_id, n.id::text, coalesce(n.name,'Nurse'),
             coalesce(b.total_amount,0)::numeric, lower(coalesce(b.payment_method,'')), case when b.completed_at is not null then 'completed' else lower(coalesce(b.status,'')) end
        into v_owner,v_partner_id,v_partner_name,v_amount,v_method,v_booking_status
        from public.nurse_bookings b join public.nurses n on n.id=b.nurse_id
       where b.id=new.booking_id;
    elsif new.service_type = 'ambulance_booking' then
      select d.auth_user_id, d.id::text, coalesce(d.driver_name,'Ambulance Partner'),
             coalesce(nullif(b.fare_final,0),b.fare_estimate,0)::numeric, lower(coalesce(b.payment_method,'')), lower(coalesce(b.status,''))
        into v_owner,v_partner_id,v_partner_name,v_amount,v_method,v_booking_status
        from public.ambulance_bookings b join public.ambulance_drivers d on d.id=b.driver_id
       where b.id=new.booking_id;
    elsif new.service_type = 'lab_booking' then
      select c.auth_user_id, c.id::text, coalesce(c.full_name,'Lab Partner'),
             coalesce(b.test_price,0)::numeric, lower(coalesce(nullif(b.payment_method,''),b.payment_mode,'')), lower(coalesce(b.status,''))
        into v_owner,v_partner_id,v_partner_name,v_amount,v_method,v_booking_status
        from public.lab_bookings b join public.sample_collectors c on c.id=b.collector_id
       where b.id=new.booking_id;
    else
      raise exception 'Unsupported COD service';
    end if;

    if v_owner is null or v_owner <> v_uid then raise exception 'You are not assigned to this COD collection'; end if;
    v_method := replace(replace(coalesce(v_method,''),'_',' '),'-',' ');
    v_booking_status := coalesce(v_booking_status,'');
    if v_booking_status not in ('delivered','completed') then raise exception 'COD can be recorded only after the order or booking is completed'; end if;
    if new.service_type = 'ambulance_booking' then
      if v_method <> 'cod' then raise exception 'This ambulance booking is not marked for COD collection'; end if;
    elsif v_method not in ('cod','cash','cash on delivery','cash on service') then
      raise exception 'This booking is not COD';
    end if;
    if v_amount <= 0 then raise exception 'Booking amount is invalid'; end if;

    new.partner_id := v_partner_id;
    new.partner_name := v_partner_name;
    new.booking_ref := upper(left(new.service_type,3)) || '-' || left(new.booking_id::text,8);
    new.amount := v_amount;
    new.currency := 'INR';
    new.collection_status := 'collected';
    new.collected_at := now();
    new.created_at := now();
    new.updated_at := now();
    new.remittance_status := 'due';
    new.remittance_amount := null;
    new.remittance_reference := null;
    new.submitted_at := null;
    new.verified_at := null;
    new.verified_by := null;
    new.admin_note := null;
    return new;
  end if;

  if public.is_admin() then
    if new.remittance_status = 'verified' then
      new.verified_at := now();
      new.verified_by := v_uid;
    elsif new.remittance_status = 'rejected' then
      new.verified_at := null;
      new.verified_by := null;
    end if;
    new.updated_at := now();
    return new;
  end if;

  if v_uid is null or old.partner_auth_user_id <> v_uid
     or old.remittance_status not in ('due','rejected')
     or new.remittance_status <> 'submitted'
     or new.id <> old.id
     or new.service_type <> old.service_type
     or new.booking_id <> old.booking_id
     or new.partner_auth_user_id <> old.partner_auth_user_id
     or new.amount <> old.amount
     or new.partner_id <> old.partner_id
     or new.partner_name <> old.partner_name
     or new.booking_ref <> old.booking_ref
     or new.currency <> old.currency
     or new.collection_status <> old.collection_status
     or new.remittance_proof_path is distinct from old.remittance_proof_path
     or new.collected_at <> old.collected_at
     or new.created_at <> old.created_at
     or new.verified_at is distinct from old.verified_at
     or new.verified_by is distinct from old.verified_by
     or new.admin_note is distinct from old.admin_note then
    raise exception 'Only a pending COD remittance can be submitted by its assigned partner';
  end if;
  if coalesce(trim(new.remittance_reference),'') = '' then
    raise exception 'Enter the bank or UPI transfer reference';
  end if;
  new.remittance_amount := old.amount;
  new.remittance_reference := trim(new.remittance_reference);
  new.submitted_at := now();
  new.admin_note := null;
  new.verified_at := null;
  new.verified_by := null;
  new.updated_at := now();
  return new;
end;
$$;

revoke all on function public.guard_partner_cod_remittance() from public, anon, authenticated;
