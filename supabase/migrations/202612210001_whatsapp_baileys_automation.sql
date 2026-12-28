-- MediFinder India: optional self-hosted WhatsApp bridge + order event outbox.
-- Safe by default: automation remains disabled and dry_run remains enabled until explicitly configured.
begin;

alter table public.whatsapp_message_queue
  add column if not exists message_text text,
  add column if not exists order_id text,
  add column if not exists source_table text,
  add column if not exists source_id text,
  add column if not exists metadata jsonb not null default '{}'::jsonb;

alter table public.whatsapp_automation_settings
  drop constraint if exists whatsapp_automation_settings_provider_check;
alter table public.whatsapp_automation_settings
  add constraint whatsapp_automation_settings_provider_check
  check (provider in ('meta_cloud_api','openwa','baileys'));

alter table public.orders
  add column if not exists whatsapp_tracking_token text
  not null default replace(gen_random_uuid()::text, '-', '');
create unique index if not exists orders_whatsapp_tracking_token_uidx
  on public.orders(whatsapp_tracking_token);

create table if not exists public.whatsapp_notification_contacts (
  id uuid primary key default gen_random_uuid(),
  recipient_role text not null default 'admin'
    check (recipient_role in ('admin')),
  label text not null default 'Admin',
  phone_e164 text not null check (phone_e164 ~ '^\+[1-9][0-9]{7,14}$'),
  enabled boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique(recipient_role, phone_e164)
);
alter table public.whatsapp_notification_contacts enable row level security;
revoke all on public.whatsapp_notification_contacts from anon, authenticated;

create or replace function public.mf_whatsapp_phone_e164(p_phone text)
returns text language plpgsql immutable
set search_path = pg_catalog
as $$
declare d text;
begin
  d := regexp_replace(coalesce(p_phone,''), '[^0-9]', '', 'g');
  if length(d)=10 then return '+91'||d; end if;
  if length(d)=12 and left(d,2)='91' then return '+'||d; end if;
  if length(d) between 8 and 15 then return '+'||d; end if;
  return null;
end;
$$;

create or replace function public.mf_whatsapp_enqueue_order_message(
  p_event text, p_role text, p_phone text, p_order_id text,
  p_message text, p_meta jsonb default '{}'::jsonb
) returns void
language plpgsql security definer
set search_path = pg_catalog, public
as $$
declare v_phone text;
begin
  v_phone := public.mf_whatsapp_phone_e164(p_phone);
  if v_phone is null or length(coalesce(p_message,''))=0 then return; end if;
  insert into public.whatsapp_message_queue(
    event_type, recipient_role, recipient_e164, template_name,
    template_language, template_params, message_text, order_id,
    source_table, source_id, metadata, idempotency_key
  ) values (
    p_event, p_role, v_phone, p_event, 'en',
    coalesce(p_meta,'{}'::jsonb), p_message, p_order_id,
    coalesce(p_meta->>'source_table','orders'), coalesce(p_meta->>'source_id',p_order_id),
    coalesce(p_meta,'{}'::jsonb),
    p_event||':'||coalesce(p_order_id,'')||':'||p_role||':'||v_phone
  ) on conflict (idempotency_key) do nothing;
end;
$$;

create or replace function public.mf_whatsapp_order_event_trigger()
returns trigger
language plpgsql security definer
set search_path = pg_catalog, public
as $$
declare
  cfg public.whatsapp_automation_settings%rowtype;
  v_order_id text;
  v_token text;
  v_invoice text;
  v_tracking text;
  v_status text;
  v_event text;
  v_message text;
  v_phone text;
  v_merchant_phone text;
  v_rider_phone text;
  v_total text;
  v_meta jsonb;
  v_customer_allowed boolean := false;
  v_merchant_allowed boolean := false;
  v_rider_allowed boolean := false;
begin
  select * into cfg from public.whatsapp_automation_settings where id=true;
  if not found or not cfg.automation_enabled or cfg.dry_run or cfg.provider <> 'baileys' then
    if tg_op='DELETE' then return old; else return new; end if;
  end if;

  v_order_id := coalesce(nullif(new.order_id,''), new.id::text);
  v_token := new.whatsapp_tracking_token;
  v_invoice := 'https://medifinderindia.com/order-receipt.html?type=order&order_id='||replace(v_order_id,' ','%20');
  v_tracking := 'https://medifinderindia.com/track-order.html?token='||coalesce(v_token,'');
  v_status := coalesce(new.status,'pending');
  v_total := coalesce(new.final_amount,new.total_amount,new.total,0)::text;
  v_meta := jsonb_build_object('order_id',v_order_id,'status',v_status,'invoice_url',v_invoice,'tracking_url',v_tracking,'total',v_total);

  if tg_op='INSERT' then
    v_event := 'order_created';
    v_message := 'MediFinder India: We received your order '||v_order_id||'. Amount: ₹'||v_total||'. Status: '||v_status||E'\nInvoice: '||v_invoice||E'\nTrack order: '||v_tracking;
  elsif new.payment_status is distinct from old.payment_status then
    v_event := 'payment_status_'||lower(regexp_replace(coalesce(new.payment_status,'updated'),'[^a-zA-Z0-9]+','_','g'));
    v_message := 'MediFinder India payment update for order '||v_order_id||': '||coalesce(new.payment_status,'Updated')||'.';
  elsif new.status is distinct from old.status then
    v_event := 'order_status_'||lower(regexp_replace(coalesce(new.status,'updated'),'[^a-zA-Z0-9]+','_','g'));
    v_message := 'MediFinder India: Order '||v_order_id||' status is now '||coalesce(new.status,'Updated')||E'\nTrack: '||v_tracking;
  elsif new.rider_id is distinct from old.rider_id and new.rider_id is not null then
    v_event := 'rider_assigned';
    v_message := 'MediFinder India: A delivery partner has been assigned to order '||v_order_id||E'\nTrack: '||v_tracking;
  elsif new.rider_pickup_stage is distinct from old.rider_pickup_stage then
    v_event := 'delivery_stage_'||lower(regexp_replace(coalesce(new.rider_pickup_stage,'updated'),'[^a-zA-Z0-9]+','_','g'));
    v_message := 'MediFinder India delivery update for order '||v_order_id||': '||coalesce(new.rider_pickup_stage,'Updated')||E'\nTrack: '||v_tracking;
  elsif new.courier_tracking is distinct from old.courier_tracking and nullif(new.courier_tracking,'') is not null then
    v_event := 'courier_tracking_ready';
    v_message := 'MediFinder India: Tracking is available for order '||v_order_id||'. AWB: '||new.courier_tracking||E'\nTrack: '||v_tracking;
  else
    return new;
  end if;

  -- Customer messages require recorded transactional/all consent.
  v_phone := public.mf_whatsapp_phone_e164(coalesce(new.customer_phone,new.user_phone));
  if v_phone is not null then
    select exists(
      select 1 from public.whatsapp_opt_ins oi
      where oi.phone_e164=v_phone and oi.consent_status='opted_in'
        and oi.consent_scope in ('transactional','all')
    ) into v_customer_allowed;
    if v_customer_allowed then
      perform public.mf_whatsapp_enqueue_order_message(v_event,'customer',v_phone,v_order_id,v_message,v_meta);
    end if;
  end if;

  -- Merchant/rider updates are sent only to partners who explicitly opted in.
  if new.merchant_id is not null then
    select phone into v_merchant_phone from public.merchants where id=new.merchant_id;
    v_merchant_phone := public.mf_whatsapp_phone_e164(v_merchant_phone);
    if v_merchant_phone is not null then
      select exists(select 1 from public.whatsapp_opt_ins oi where oi.phone_e164=v_merchant_phone and oi.consent_status='opted_in' and oi.consent_scope in ('transactional','all')) into v_merchant_allowed;
      if v_merchant_allowed and (tg_op='INSERT' or new.status is distinct from old.status or new.payment_status is distinct from old.payment_status) then
        perform public.mf_whatsapp_enqueue_order_message(case when tg_op='INSERT' then 'merchant_new_order' else v_event end,'merchant',v_merchant_phone,v_order_id,'MediFinder India: Order '||v_order_id||' update. Status: '||v_status||'. Amount: ₹'||v_total||E'\nOpen Merchant Portal: https://medifinderindia.com/merchant-auth.html',v_meta);
      end if;
    end if;
  end if;

  if new.rider_id is not null then
    select phone into v_rider_phone from public.riders where id=new.rider_id;
    v_rider_phone := public.mf_whatsapp_phone_e164(v_rider_phone);
    if v_rider_phone is not null then
      select exists(select 1 from public.whatsapp_opt_ins oi where oi.phone_e164=v_rider_phone and oi.consent_status='opted_in' and oi.consent_scope in ('transactional','all')) into v_rider_allowed;
      if v_rider_allowed and (tg_op='INSERT' or new.rider_id is distinct from old.rider_id or new.status is distinct from old.status or new.rider_pickup_stage is distinct from old.rider_pickup_stage) then
        perform public.mf_whatsapp_enqueue_order_message(case when tg_op='INSERT' or new.rider_id is distinct from old.rider_id then 'rider_assignment' else v_event end,'rider',v_rider_phone,v_order_id,'MediFinder India: Delivery update for order '||v_order_id||'. Please open Rider Portal: https://medifinderindia.com/rider.html',v_meta);
      end if;
    end if;
  end if;

  -- Admin contacts are manually configured and disabled by default.
  for v_phone in select phone_e164 from public.whatsapp_notification_contacts where recipient_role='admin' and enabled loop
    perform public.mf_whatsapp_enqueue_order_message(v_event,'admin',v_phone,v_order_id,'MediFinder India Admin Alert: Order '||v_order_id||'. Status: '||v_status||'. Amount: ₹'||v_total||E'\nAdmin Dashboard: https://medifinderindia.com/admin.html',v_meta);
  end loop;

  return new;
end;
$$;

revoke all on function public.mf_whatsapp_phone_e164(text) from public, anon, authenticated;
revoke all on function public.mf_whatsapp_enqueue_order_message(text,text,text,text,text,jsonb) from public, anon, authenticated;
revoke all on function public.mf_whatsapp_order_event_trigger() from public, anon, authenticated;

drop trigger if exists trg_mf_whatsapp_order_events on public.orders;
create trigger trg_mf_whatsapp_order_events
after insert or update of status, payment_status, rider_id, rider_pickup_stage, courier_tracking
on public.orders
for each row execute function public.mf_whatsapp_order_event_trigger();

create or replace function public.get_public_order_tracking(p_token text)
returns jsonb
language sql
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'order_id', o.order_id,
    'status', o.status,
    'created_at', o.created_at,
    'updated_at', o.updated_at,
    'delivered_at', o.delivered_at,
    'rider_lat', o.rider_lat,
    'rider_lon', o.rider_lon,
    'location_updated_at', o.location_updated_at,
    'courier_name', o.courier_name,
    'courier_provider', o.courier_provider,
    'courier_tracking', o.courier_tracking,
    'tracking_events', coalesce((
      select jsonb_agg(jsonb_build_object(
        'status', e.status, 'location', e.location,
        'description', e.description, 'event_time', e.event_time
      ) order by e.event_time desc)
      from (select * from public.order_tracking_events e where e.order_id=o.order_id order by e.event_time desc limit 12) e
    ), '[]'::jsonb)
  )
  from public.orders o
  where o.whatsapp_tracking_token = p_token
    and p_token ~ '^[a-f0-9]{32}$'
  limit 1;
$$;
revoke all on function public.get_public_order_tracking(text) from public;
grant execute on function public.get_public_order_tracking(text) to anon, authenticated;



-- Account-owned transactional opt-in. Users may manage only their own consent rows.
grant usage on schema public to authenticated;
grant select, insert, update on table public.whatsapp_opt_ins to authenticated;

create unique index if not exists whatsapp_opt_ins_user_phone_scope_uidx
  on public.whatsapp_opt_ins(user_id, phone_e164, consent_scope)
;

drop policy if exists whatsapp_opt_ins_select_own on public.whatsapp_opt_ins;
create policy whatsapp_opt_ins_select_own on public.whatsapp_opt_ins
  for select to authenticated using (user_id = (select auth.uid()));

drop policy if exists whatsapp_opt_ins_insert_own on public.whatsapp_opt_ins;
create policy whatsapp_opt_ins_insert_own on public.whatsapp_opt_ins
  for insert to authenticated with check (user_id = (select auth.uid()));

drop policy if exists whatsapp_opt_ins_update_own on public.whatsapp_opt_ins;
create policy whatsapp_opt_ins_update_own on public.whatsapp_opt_ins
  for update to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

-- Service-booking notifications (nurse, lab, ambulance and doctor).
-- Only transactional updates; no diagnosis, prescription, test result or clinical notes are included.
create or replace function public.mf_whatsapp_service_event_trigger()
returns trigger
language plpgsql security definer
set search_path = pg_catalog, public
as $$
declare
  cfg public.whatsapp_automation_settings%rowtype;
  n jsonb := to_jsonb(new);
  o jsonb;
  v_ref text;
  v_status text;
  v_event text;
  v_phone text;
  v_provider_phone text;
  v_provider_id text;
  v_invoice text;
  v_message text;
  v_customer_allowed boolean := false;
  v_provider_allowed boolean := false;
  v_table_label text;
begin
  if tg_op='UPDATE' then o := to_jsonb(old); else o := '{}'::jsonb; end if;
  select * into cfg from public.whatsapp_automation_settings where id=true;
  if not found or not cfg.automation_enabled or cfg.dry_run or cfg.provider <> 'baileys' then
    return new;
  end if;

  v_ref := coalesce(n->>'booking_code',n->>'booking_id',n->>'id');
  v_status := coalesce(n->>'booking_status',n->>'status','pending');
  v_table_label := case tg_table_name
    when 'nurse_bookings' then 'Nurse booking'
    when 'lab_bookings' then 'Home lab booking'
    when 'ambulance_bookings' then 'Ambulance booking'
    when 'doctor_bookings' then 'Doctor appointment'
    else 'Healthcare booking'
  end;

  if tg_op='INSERT' then
    v_event := tg_table_name||'_created';
  elsif coalesce(n->>'status','') is distinct from coalesce(o->>'status','')
     or coalesce(n->>'booking_status','') is distinct from coalesce(o->>'booking_status','') then
    v_event := tg_table_name||'_status_'||lower(regexp_replace(v_status,'[^a-zA-Z0-9]+','_','g'));
  elsif coalesce(n->>'payment_status','') is distinct from coalesce(o->>'payment_status','') then
    v_event := tg_table_name||'_payment_updated';
  elsif coalesce(n->>'nurse_id',n->>'collector_id',n->>'driver_id',n->>'doctor_id','')
       is distinct from coalesce(o->>'nurse_id',o->>'collector_id',o->>'driver_id',o->>'doctor_id','') then
    v_event := tg_table_name||'_provider_assigned';
  else
    return new;
  end if;

  v_phone := public.mf_whatsapp_phone_e164(coalesce(n->>'contact_no',n->>'patient_phone',n->>'contact_phone',n->>'phone'));
  v_provider_id := coalesce(n->>'nurse_id',n->>'collector_id',n->>'driver_id',n->>'doctor_id');
  if tg_table_name='nurse_bookings' and v_provider_id is not null then
    select public.mf_whatsapp_phone_e164(coalesce(whatsapp_no,contact_no)) into v_provider_phone from public.nurses where id=v_provider_id::uuid;
  elsif tg_table_name='lab_bookings' and v_provider_id is not null then
    select public.mf_whatsapp_phone_e164(phone) into v_provider_phone from public.sample_collectors where id=v_provider_id::uuid;
  elsif tg_table_name='ambulance_bookings' and v_provider_id is not null then
    select public.mf_whatsapp_phone_e164(phone) into v_provider_phone from public.ambulance_drivers where id=v_provider_id::uuid;
  elsif tg_table_name='doctor_bookings' and v_provider_id is not null then
    select public.mf_whatsapp_phone_e164(phone) into v_provider_phone from public.doctors where id=v_provider_id::uuid;
  end if;

  if tg_table_name in ('nurse_bookings','lab_bookings','ambulance_bookings') then
    v_invoice := 'https://medifinderindia.com/order-receipt.html?type='||
      case tg_table_name when 'nurse_bookings' then 'nurse' when 'lab_bookings' then 'lab' else 'ambulance' end||
      '&id='||v_ref;
  else
    v_invoice := 'https://medifinderindia.com/user.html';
  end if;

  v_message := 'MediFinder India: '||v_table_label||' '||v_ref||' update. Status: '||v_status||
    E'\nDetails: https://medifinderindia.com/user.html'||
    case when tg_table_name in ('nurse_bookings','lab_bookings','ambulance_bookings') then E'\nInvoice: '||v_invoice else '' end;

  if v_phone is not null then
    select exists(select 1 from public.whatsapp_opt_ins oi where oi.phone_e164=v_phone
      and oi.consent_status='opted_in' and oi.consent_scope in ('transactional','all')) into v_customer_allowed;
    if v_customer_allowed then
      perform public.mf_whatsapp_enqueue_order_message(v_event,'customer',v_phone,v_ref,v_message,
        jsonb_build_object('source_table',tg_table_name,'booking_id',v_ref,'status',v_status,'invoice_url',v_invoice));
    end if;
  end if;

  if v_provider_phone is not null then
    select exists(select 1 from public.whatsapp_opt_ins oi where oi.phone_e164=v_provider_phone
      and oi.consent_status='opted_in' and oi.consent_scope in ('transactional','all')) into v_provider_allowed;
    if v_provider_allowed then
      perform public.mf_whatsapp_enqueue_order_message(v_event,'provider',v_provider_phone,v_ref,
        'MediFinder India: Your '||lower(v_table_label)||' '||v_ref||' has an update. Status: '||v_status||E'\nOpen your partner portal to view details.',
        jsonb_build_object('source_table',tg_table_name,'booking_id',v_ref,'status',v_status));
    end if;
  end if;

  for v_phone in select phone_e164 from public.whatsapp_notification_contacts where recipient_role='admin' and enabled loop
    perform public.mf_whatsapp_enqueue_order_message(v_event,'admin',v_phone,v_ref,
      'MediFinder India Admin Alert: '||v_table_label||' '||v_ref||'. Status: '||v_status||E'\nAdmin Dashboard: https://medifinderindia.com/admin.html',
      jsonb_build_object('source_table',tg_table_name,'booking_id',v_ref,'status',v_status));
  end loop;

  return new;
end;
$$;
revoke all on function public.mf_whatsapp_service_event_trigger() from public, anon, authenticated;

drop trigger if exists trg_mf_whatsapp_nurse_events on public.nurse_bookings;
create trigger trg_mf_whatsapp_nurse_events after insert or update on public.nurse_bookings
for each row execute function public.mf_whatsapp_service_event_trigger();

drop trigger if exists trg_mf_whatsapp_lab_events on public.lab_bookings;
create trigger trg_mf_whatsapp_lab_events after insert or update on public.lab_bookings
for each row execute function public.mf_whatsapp_service_event_trigger();

drop trigger if exists trg_mf_whatsapp_ambulance_events on public.ambulance_bookings;
create trigger trg_mf_whatsapp_ambulance_events after insert or update on public.ambulance_bookings
for each row execute function public.mf_whatsapp_service_event_trigger();

drop trigger if exists trg_mf_whatsapp_doctor_events on public.doctor_bookings;
create trigger trg_mf_whatsapp_doctor_events after insert or update on public.doctor_bookings
for each row execute function public.mf_whatsapp_service_event_trigger();

commit;
