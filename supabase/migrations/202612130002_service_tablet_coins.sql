-- Tablet Coin integration for Doctor Consult (redeem + earn), Lab Test (earn), and Home Nurse (earn).

alter table public.doctor_bookings
  add column if not exists coins_used integer not null default 0 check (coins_used >= 0),
  add column if not exists coin_discount numeric(10,2) not null default 0 check (coin_discount >= 0);

drop function if exists public.create_doctor_chamber_booking_internal(uuid,uuid,date,text,text,integer,text,text,text,text,text,text,text,text);
drop function if exists public.book_doctor_pay_at_chamber(uuid,date,text,text,integer,text,text,text,text);

create or replace function public.create_doctor_chamber_booking_internal(
  p_user_id uuid,
  p_schedule_id uuid,
  p_date date,
  p_slot_time text,
  p_patient_name text,
  p_patient_age integer,
  p_patient_gender text,
  p_patient_phone text,
  p_symptoms text,
  p_prescription_url text,
  p_payment_method text,
  p_payment_status text,
  p_utr text default null,
  p_gateway_order_id text default null,
  p_coins_to_spend integer default 0
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  v_sched public.doctor_schedules%rowtype;
  v_doc public.doctors%rowtype;
  v_chamber public.chambers%rowtype;
  v_exc public.doctor_schedule_exceptions%rowtype;
  v_now_ist timestamp := (now() at time zone 'Asia/Kolkata');
  v_today date := v_now_ist::date;
  v_now_time time := v_now_ist::time;
  v_start time;
  v_end time;
  v_cursor time;
  v_token integer := 1;
  v_matched_token integer := null;
  v_label text;
  v_booked_count integer := 0;
  v_gross numeric(10,2);
  v_coins integer := greatest(0, coalesce(p_coins_to_spend, 0));
  v_coin_balance integer := 0;
  v_max_coins integer := 0;
  v_total numeric(10,2);
  v_code text;
  v_booking_id uuid;
  v_name text := btrim(coalesce(p_patient_name, ''));
  v_phone text := regexp_replace(coalesce(p_patient_phone, ''), '\D', '', 'g');
  v_gender text := nullif(btrim(coalesce(p_patient_gender, '')), '');
  v_slot text := btrim(coalesce(p_slot_time, ''));
begin
  if p_user_id is null then
    raise exception 'Please sign in before booking a doctor.' using errcode = '28000';
  end if;
  if v_name = '' or length(v_phone) <> 10 or v_phone !~ '^[6-9][0-9]{9}$' then
    raise exception 'Enter a valid patient name and 10-digit Indian mobile number.' using errcode = '22023';
  end if;
  if p_patient_age is not null and (p_patient_age < 0 or p_patient_age > 120) then
    raise exception 'Enter a valid patient age.' using errcode = '22023';
  end if;
  if v_gender is not null and v_gender not in ('Male','Female','Other') then
    raise exception 'Invalid gender selected.' using errcode = '22023';
  end if;
  if p_payment_method not in ('online','pay_at_chamber') then
    raise exception 'Invalid payment method.' using errcode = '22023';
  end if;

  select * into v_sched
  from public.doctor_schedules
  where id = p_schedule_id and is_active = true
  for update;

  if not found then
    raise exception 'Selected chamber schedule is no longer available.' using errcode = 'P0001';
  end if;

  if p_payment_method = 'online' and not v_sched.allow_online_pay then
    raise exception 'Online payment is disabled for this schedule.' using errcode = 'P0001';
  end if;
  if p_payment_method = 'pay_at_chamber' and not v_sched.allow_pay_at_chamber then
    raise exception 'Pay at Chamber is disabled for this schedule.' using errcode = 'P0001';
  end if;

  select * into v_doc from public.doctors where id = v_sched.doctor_id and is_active = true and admin_verified = true;
  if not found then raise exception 'Doctor is currently unavailable.' using errcode = 'P0001'; end if;

  select * into v_chamber from public.chambers where id = v_sched.chamber_id and is_active = true;
  if not found then raise exception 'Chamber is currently unavailable.' using errcode = 'P0001'; end if;

  if p_date is null or p_date < v_today then
    raise exception 'Selected appointment date has passed.' using errcode = '22023';
  end if;
  if extract(dow from p_date)::smallint <> v_sched.day_of_week then
    raise exception 'Doctor does not sit on the selected date.' using errcode = '22023';
  end if;

  select * into v_exc
  from public.doctor_schedule_exceptions
  where doctor_id = v_sched.doctor_id
    and chamber_id = v_sched.chamber_id
    and exception_date = p_date
    and (schedule_id is null or schedule_id = v_sched.id)
  order by (schedule_id is not null) desc
  limit 1;

  if found and v_exc.is_cancelled then
    raise exception 'Doctor is unavailable on this date: %', coalesce(nullif(btrim(v_exc.reason),''), 'Chamber closed') using errcode = 'P0001';
  end if;

  v_start := coalesce(v_exc.custom_start_time, v_sched.start_time);
  v_end := coalesce(v_exc.custom_end_time, v_sched.end_time);

  v_cursor := v_start;
  while v_cursor < v_end and v_token <= v_sched.max_tokens loop
    v_label := to_char(v_cursor, 'HH12:MI AM');
    if v_label = v_slot then
      if p_date = v_today and v_cursor <= v_now_time then
        raise exception 'This time slot has already passed. Please select a later slot.' using errcode = 'P0001';
      end if;
      v_matched_token := v_token;
      exit;
    end if;
    v_token := v_token + 1;
    v_cursor := v_cursor + make_interval(mins => v_sched.slot_minutes);
  end loop;

  if v_matched_token is null then
    raise exception 'Selected token time slot is invalid for this schedule.' using errcode = '22023';
  end if;

  select count(*) into v_booked_count
  from public.doctor_bookings
  where schedule_id = p_schedule_id
    and appointment_date = p_date
    and status <> 'cancelled';

  if v_booked_count >= v_sched.max_tokens then
    raise exception 'All tokens for this session are booked. Please choose another date.' using errcode = 'P0001';
  end if;

  if exists (
    select 1 from public.doctor_bookings
    where schedule_id = p_schedule_id
      and appointment_date = p_date
      and status <> 'cancelled'
      and (slot_time = v_slot or token_number = v_matched_token)
  ) then
    raise exception 'This token/time slot was just booked by another patient. Please pick another slot.' using errcode = 'P0001';
  end if;

  v_gross := round(v_sched.consultation_fee + v_sched.platform_fee, 2);
  v_max_coins := case
    when p_payment_method = 'online' then greatest(0, floor(v_gross - 1)::integer)
    else greatest(0, floor(v_gross)::integer)
  end;

  if v_coins > 0 then
    if v_coins > v_max_coins then
      raise exception 'Tablet Coin discount exceeds the allowed limit for this appointment.' using errcode = 'P0001';
    end if;
    select coalesce(coins, 0) into v_coin_balance
    from public.profiles
    where id = p_user_id::text
    for update;
    if not found or v_coin_balance < v_coins then
      raise exception 'Your Tablet Coin balance has changed. Please refresh and try again.' using errcode = 'P0001';
    end if;
  end if;

  v_total := round(greatest(0, v_gross - v_coins), 2);
  v_code := 'DOC-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 8));

  insert into public.doctor_bookings (
    booking_code, user_id, doctor_id, chamber_id, schedule_id,
    appointment_date, session_label, slot_time, token_number,
    patient_name, patient_age, patient_gender, patient_phone,
    symptoms, prescription_url,
    consultation_fee, platform_fee, coins_used, coin_discount, total_amount,
    payment_method, payment_status, utr, gateway_order_id, status
  ) values (
    v_code, p_user_id, v_doc.id, v_chamber.id, v_sched.id,
    p_date, v_sched.session_label, v_slot, v_matched_token,
    v_name, p_patient_age, v_gender, v_phone,
    nullif(btrim(coalesce(p_symptoms, '')), ''), nullif(btrim(coalesce(p_prescription_url, '')), ''),
    v_sched.consultation_fee, v_sched.platform_fee, v_coins, v_coins, v_total,
    p_payment_method, p_payment_status, p_utr, p_gateway_order_id, 'confirmed'
  ) returning id into v_booking_id;

  if v_coins > 0 then
    update public.profiles
    set coins = coalesce(coins, 0) - v_coins,
        updated_at = now()
    where id = p_user_id::text and coalesce(coins, 0) >= v_coins;
    if not found then
      raise exception 'Tablet Coin deduction failed.' using errcode = 'P0001';
    end if;
    insert into public.coin_transactions(user_id, type, amount, reason, ref_id)
    values(p_user_id, 'redeem', v_coins, 'Used on Doctor Consult', v_code);
  end if;

  return jsonb_build_object(
    'success', true,
    'booking_id', v_booking_id,
    'booking_code', v_code,
    'token_number', v_matched_token,
    'slot_time', v_slot,
    'appointment_date', p_date,
    'coins_used', v_coins,
    'total_amount', v_total,
    'doctor_name', v_doc.full_name,
    'chamber_name', v_chamber.name
  );
end;
$function$;

create or replace function public.book_doctor_pay_at_chamber(
  p_schedule_id uuid,
  p_date date,
  p_slot_time text,
  p_patient_name text,
  p_patient_age integer default null,
  p_patient_gender text default null,
  p_patient_phone text default null,
  p_symptoms text default null,
  p_prescription_url text default null,
  p_coins_to_spend integer default 0
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
begin
  return public.create_doctor_chamber_booking_internal(
    auth.uid(),
    p_schedule_id,
    p_date,
    p_slot_time,
    p_patient_name,
    p_patient_age,
    p_patient_gender,
    p_patient_phone,
    p_symptoms,
    p_prescription_url,
    'pay_at_chamber',
    'pay_at_chamber',
    null,
    null,
    coalesce(p_coins_to_spend, 0)
  );
end;
$function$;

create or replace function public.finalize_doctor_booking_draft(p_draft_id text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  v_draft public.doctor_booking_drafts%rowtype;
  v_payload jsonb;
  v_result jsonb;
  v_existing public.doctor_bookings%rowtype;
begin
  select * into v_draft
  from public.doctor_booking_drafts
  where id = p_draft_id
  for update;

  if not found then
    raise exception 'Booking payment draft not found.' using errcode = 'P0001';
  end if;

  if v_draft.status = 'finalized' and v_draft.booking_id is not null then
    select * into v_existing from public.doctor_bookings where id = v_draft.booking_id;
    return jsonb_build_object(
      'success', true,
      'already_finalized', true,
      'booking_id', v_existing.id,
      'booking_code', v_existing.booking_code,
      'token_number', v_existing.token_number,
      'slot_time', v_existing.slot_time,
      'appointment_date', v_existing.appointment_date
    );
  end if;

  if v_draft.status <> 'verified' or nullif(btrim(coalesce(v_draft.utr,'')), '') is null then
    raise exception 'Payment is not verified yet.' using errcode = 'P0001';
  end if;

  v_payload := v_draft.booking_payload;
  v_result := public.create_doctor_chamber_booking_internal(
    v_draft.user_id,
    v_draft.schedule_id,
    v_draft.appointment_date,
    v_draft.slot_time,
    v_payload->>'patient_name',
    nullif(v_payload->>'patient_age', '')::integer,
    v_payload->>'patient_gender',
    v_payload->>'patient_phone',
    v_payload->>'symptoms',
    v_payload->>'prescription_url',
    'online',
    'paid',
    v_draft.utr,
    v_draft.gateway_order_id,
    coalesce((v_payload->>'coins_to_spend')::integer, 0)
  );

  update public.doctor_booking_drafts
  set status = 'finalized',
      booking_id = (v_result->>'booking_id')::uuid,
      updated_at = now()
  where id = v_draft.id;

  return v_result;
end;
$function$;

create or replace function public.cancel_doctor_booking(
  p_booking_id uuid,
  p_reason text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  v_uid uuid := auth.uid();
  v_row public.doctor_bookings%rowtype;
begin
  if v_uid is null then raise exception 'Authentication required' using errcode = '28000'; end if;

  select * into v_row
  from public.doctor_bookings
  where id = p_booking_id
    and (user_id = v_uid or public.is_admin())
  for update;

  if not found then
    raise exception 'Appointment booking not found.' using errcode = 'P0001';
  end if;

  if v_row.status in ('completed', 'cancelled') then
    raise exception 'This appointment can no longer be cancelled.' using errcode = 'P0001';
  end if;

  update public.doctor_bookings
  set status = 'cancelled',
      cancel_reason = nullif(btrim(coalesce(p_reason, '')), ''),
      cancelled_at = now(),
      updated_at = now()
  where id = v_row.id;

  if coalesce(v_row.coins_used, 0) > 0 then
    update public.profiles
    set coins = coalesce(coins, 0) + v_row.coins_used,
        updated_at = now()
    where id = v_row.user_id::text;
    insert into public.coin_transactions(user_id, type, amount, reason, ref_id)
    values(v_row.user_id, 'refund', v_row.coins_used, 'Refunded cancelled Doctor Consult', v_row.booking_code);
  end if;

  return jsonb_build_object('success', true, 'booking_id', v_row.id, 'status', 'cancelled');
end;
$function$;

revoke all on function public.create_doctor_chamber_booking_internal(uuid,uuid,date,text,text,integer,text,text,text,text,text,text,text,text,integer) from public, anon, authenticated;
revoke all on function public.book_doctor_pay_at_chamber(uuid,date,text,text,integer,text,text,text,text,integer) from public, anon;
grant execute on function public.book_doctor_pay_at_chamber(uuid,date,text,text,integer,text,text,text,text,integer) to authenticated;

-- Automatic Tablet Coin reward (+10 coins) when a Doctor, Lab, or Nurse booking is completed
create or replace function public.award_service_booking_coins()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  v_status text := lower(btrim(coalesce(new.status, '')));
  v_old text := lower(btrim(coalesce(old.status, '')));
  v_uid uuid;
  v_type text;
  v_reason text;
  v_ref text;
  v_reward integer := 10;
begin
  if TG_TABLE_NAME = 'doctor_bookings' then
    if v_status <> 'completed' or v_old = 'completed' then return new; end if;
    v_uid := new.user_id;
    v_type := 'doctor_consult';
    v_reason := 'Doctor Consult completed bonus';
    v_ref := new.booking_code;
  elsif TG_TABLE_NAME = 'lab_bookings' then
    if v_status not in ('completed', 'report_ready', 'reported') or v_old in ('completed', 'report_ready', 'reported') then return new; end if;
    v_uid := new.user_id;
    v_type := 'lab_test';
    v_reason := 'Lab Test booking completed bonus';
    v_ref := new.id::text;
  elsif TG_TABLE_NAME = 'nurse_bookings' then
    if v_status <> 'completed' or v_old = 'completed' then return new; end if;
    v_uid := new.user_id;
    v_type := 'nurse_booking';
    v_reason := 'Home Nurse booking completed bonus';
    v_ref := new.id::text;
  else
    return new;
  end if;

  if v_uid is null then return new; end if;

  if not exists (
    select 1 from public.coin_transactions
    where user_id = v_uid and type = v_type and ref_id = v_ref
  ) then
    update public.profiles
    set coins = coalesce(coins, 0) + v_reward,
        updated_at = now()
    where id = v_uid::text;
    if found then
      insert into public.coin_transactions(user_id, type, amount, reason, ref_id)
      values(v_uid, v_type, v_reward, v_reason, v_ref);
    end if;
  end if;

  return new;
end;
$function$;

drop trigger if exists trg_award_doctor_booking_coins on public.doctor_bookings;
create trigger trg_award_doctor_booking_coins
  after update of status on public.doctor_bookings
  for each row execute function public.award_service_booking_coins();

do $trg$
begin
  if to_regclass('public.lab_bookings') is not null then
    drop trigger if exists trg_award_lab_booking_coins on public.lab_bookings;
    create trigger trg_award_lab_booking_coins
      after update of status on public.lab_bookings
      for each row execute function public.award_service_booking_coins();
  end if;
  if to_regclass('public.nurse_bookings') is not null then
    drop trigger if exists trg_award_nurse_booking_coins on public.nurse_bookings;
    create trigger trg_award_nurse_booking_coins
      after update of status on public.nurse_bookings
      for each row execute function public.award_service_booking_coins();
  end if;
end
$trg$;

revoke all on function public.create_doctor_chamber_booking_internal(uuid,uuid,date,text,text,integer,text,text,text,text,text,text,text,text,integer) from public, anon, authenticated;
revoke all on function public.finalize_doctor_booking_draft(text) from public, anon, authenticated;
grant execute on function public.finalize_doctor_booking_draft(text) to service_role;
grant execute on function public.book_doctor_pay_at_chamber(uuid,date,text,text,integer,text,text,text,text,integer) to authenticated;
grant execute on function public.cancel_doctor_booking(uuid,text) to authenticated;
revoke all on function public.award_service_booking_coins() from public, anon, authenticated;
