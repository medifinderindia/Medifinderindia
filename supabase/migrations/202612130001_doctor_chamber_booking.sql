-- Nearby Chamber Doctor discovery, weekly schedule + token/time-slot booking,
-- and dual payment support (Online via FamGateway + Pay at Chamber).

create table if not exists public.doctors (
  id uuid primary key default gen_random_uuid(),
  full_name text not null,
  photo_url text,
  qualification text not null default 'MBBS',
  specialty text not null,
  experience_years integer not null default 0 check (experience_years >= 0),
  registration_no text,
  languages text[] not null default array['English','Bengali','Hindi'],
  about text,
  is_active boolean not null default true,
  admin_verified boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.chambers (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  address text not null,
  landmark text,
  city text not null,
  district text,
  state text not null default 'West Bengal',
  pincode text not null check (pincode ~ '^[1-9][0-9]{5}$'),
  lat double precision,
  lng double precision,
  phone text,
  merchant_id bigint references public.merchants(id) on delete set null,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.doctor_schedules (
  id uuid primary key default gen_random_uuid(),
  doctor_id uuid not null references public.doctors(id) on delete cascade,
  chamber_id uuid not null references public.chambers(id) on delete cascade,
  day_of_week smallint not null check (day_of_week between 0 and 6),
  session_label text not null default 'Morning' check (session_label in ('Morning','Afternoon','Evening')),
  start_time time not null,
  end_time time not null,
  slot_minutes integer not null default 15 check (slot_minutes between 5 and 120),
  max_tokens integer not null default 20 check (max_tokens between 1 and 200),
  consultation_fee numeric(10,2) not null check (consultation_fee >= 0),
  platform_fee numeric(10,2) not null default 0 check (platform_fee >= 0),
  allow_online_pay boolean not null default true,
  allow_pay_at_chamber boolean not null default true,
  follow_up_note text,
  instructions text,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (end_time > start_time),
  check (allow_online_pay or allow_pay_at_chamber)
);

create table if not exists public.doctor_schedule_exceptions (
  id uuid primary key default gen_random_uuid(),
  doctor_id uuid not null references public.doctors(id) on delete cascade,
  chamber_id uuid not null references public.chambers(id) on delete cascade,
  schedule_id uuid references public.doctor_schedules(id) on delete cascade,
  exception_date date not null,
  is_cancelled boolean not null default true,
  custom_start_time time,
  custom_end_time time,
  reason text,
  created_at timestamptz not null default now()
);

create table if not exists public.doctor_bookings (
  id uuid primary key default gen_random_uuid(),
  booking_code text not null unique,
  user_id uuid not null references auth.users(id) on delete cascade,
  doctor_id uuid not null references public.doctors(id),
  chamber_id uuid not null references public.chambers(id),
  schedule_id uuid not null references public.doctor_schedules(id),
  appointment_date date not null,
  session_label text not null,
  slot_time text not null,
  token_number integer not null check (token_number > 0),
  patient_name text not null,
  patient_age integer check (patient_age between 0 and 120),
  patient_gender text check (patient_gender in ('Male','Female','Other')),
  patient_phone text not null check (patient_phone ~ '^[6-9][0-9]{9}$'),
  symptoms text,
  prescription_url text,
  consultation_fee numeric(10,2) not null check (consultation_fee >= 0),
  platform_fee numeric(10,2) not null default 0 check (platform_fee >= 0),
  total_amount numeric(10,2) not null check (total_amount >= 0),
  payment_method text not null check (payment_method in ('online','pay_at_chamber')),
  payment_status text not null default 'pending' check (payment_status in ('pending','paid','pay_at_chamber','failed','refunded')),
  utr text,
  gateway_order_id text,
  status text not null default 'confirmed' check (status in ('pending','confirmed','checked_in','completed','cancelled')),
  cancel_reason text,
  cancelled_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.doctor_booking_drafts (
  id text primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  schedule_id uuid not null references public.doctor_schedules(id),
  appointment_date date not null,
  slot_time text not null,
  amount numeric(10,2) not null check (amount > 0),
  booking_payload jsonb not null,
  status text not null default 'draft' check (status in ('draft','gateway_opened','verified','finalized','failed')),
  gateway_order_id text unique,
  gateway_amount numeric(10,2),
  payment_url text,
  utr text,
  booking_id uuid references public.doctor_bookings(id),
  verified_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists doctors_active_specialty_idx
  on public.doctors(is_active, admin_verified, specialty);
create index if not exists chambers_active_pincode_idx
  on public.chambers(is_active, pincode);
create index if not exists doctor_schedules_doc_ch_day_idx
  on public.doctor_schedules(doctor_id, chamber_id, day_of_week) where is_active = true;
create index if not exists doctor_schedule_exceptions_lookup_idx
  on public.doctor_schedule_exceptions(doctor_id, chamber_id, exception_date);
create index if not exists doctor_bookings_user_created_idx
  on public.doctor_bookings(user_id, created_at desc);
create index if not exists doctor_bookings_schedule_date_idx
  on public.doctor_bookings(schedule_id, appointment_date) where status <> 'cancelled';
create unique index if not exists doctor_bookings_unique_active_token_idx
  on public.doctor_bookings(schedule_id, appointment_date, token_number) where status <> 'cancelled';
create unique index if not exists doctor_bookings_unique_active_slot_idx
  on public.doctor_bookings(schedule_id, appointment_date, slot_time) where status <> 'cancelled';
create index if not exists doctor_booking_drafts_user_idx
  on public.doctor_booking_drafts(user_id, created_at desc);

alter table public.doctors enable row level security;
alter table public.chambers enable row level security;
alter table public.doctor_schedules enable row level security;
alter table public.doctor_schedule_exceptions enable row level security;
alter table public.doctor_bookings enable row level security;
alter table public.doctor_booking_drafts enable row level security;

drop policy if exists doctors_public_read on public.doctors;
create policy doctors_public_read on public.doctors
  for select to anon, authenticated
  using (is_active = true and admin_verified = true);

drop policy if exists doctors_admin_all on public.doctors;
create policy doctors_admin_all on public.doctors
  for all to authenticated
  using (public.is_admin())
  with check (public.is_admin());

drop policy if exists chambers_public_read on public.chambers;
create policy chambers_public_read on public.chambers
  for select to anon, authenticated
  using (is_active = true);

drop policy if exists chambers_admin_all on public.chambers;
create policy chambers_admin_all on public.chambers
  for all to authenticated
  using (public.is_admin())
  with check (public.is_admin());

drop policy if exists doctor_schedules_public_read on public.doctor_schedules;
create policy doctor_schedules_public_read on public.doctor_schedules
  for select to anon, authenticated
  using (is_active = true);

drop policy if exists doctor_schedules_admin_all on public.doctor_schedules;
create policy doctor_schedules_admin_all on public.doctor_schedules
  for all to authenticated
  using (public.is_admin())
  with check (public.is_admin());

drop policy if exists doctor_exceptions_public_read on public.doctor_schedule_exceptions;
create policy doctor_exceptions_public_read on public.doctor_schedule_exceptions
  for select to anon, authenticated
  using (true);

drop policy if exists doctor_exceptions_admin_all on public.doctor_schedule_exceptions;
create policy doctor_exceptions_admin_all on public.doctor_schedule_exceptions
  for all to authenticated
  using (public.is_admin())
  with check (public.is_admin());

drop policy if exists doctor_bookings_select_own on public.doctor_bookings;
create policy doctor_bookings_select_own on public.doctor_bookings
  for select to authenticated
  using (auth.uid() = user_id or public.is_admin());

drop policy if exists doctor_bookings_admin_update on public.doctor_bookings;
create policy doctor_bookings_admin_update on public.doctor_bookings
  for update to authenticated
  using (public.is_admin())
  with check (public.is_admin());

drop policy if exists doctor_booking_drafts_select_own on public.doctor_booking_drafts;
create policy doctor_booking_drafts_select_own on public.doctor_booking_drafts
  for select to authenticated
  using (auth.uid() = user_id or public.is_admin());

grant select on public.doctors, public.chambers, public.doctor_schedules, public.doctor_schedule_exceptions to anon, authenticated;
grant select on public.doctor_bookings, public.doctor_booking_drafts to authenticated;

create or replace function public.mf_haversine_km(
  lat1 double precision,
  lng1 double precision,
  lat2 double precision,
  lng2 double precision
)
returns double precision
language sql
immutable
as $function$
  select case
    when lat1 is null or lng1 is null or lat2 is null or lng2 is null then null
    else round((
      6371.0 * 2.0 * asin(
        sqrt(
          least(1.0,
            power(sin(radians((lat2 - lat1) / 2.0)), 2) +
            cos(radians(lat1)) * cos(radians(lat2)) *
            power(sin(radians((lng2 - lng1) / 2.0)), 2)
          )
        )
      )
    )::numeric, 2)::double precision
  end;
$function$;

create or replace function public.get_nearby_chamber_doctors(
  p_lat double precision default null,
  p_lng double precision default null,
  p_pincode text default null,
  p_specialty text default null,
  p_day smallint default null,
  p_search text default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $function$
declare
  v_pin text := nullif(regexp_replace(coalesce(p_pincode,''), '\D', '', 'g'), '');
  v_spec text := nullif(lower(btrim(coalesce(p_specialty,''))), '');
  v_q text := nullif(lower(btrim(coalesce(p_search,''))), '');
  v_today date := (now() at time zone 'Asia/Kolkata')::date;
  v_today_dow smallint := extract(dow from (now() at time zone 'Asia/Kolkata'))::smallint;
  v_result jsonb;
begin
  with base as (
    select
      d.id as doctor_id,
      d.full_name,
      d.photo_url,
      d.qualification,
      d.specialty,
      d.experience_years,
      d.registration_no,
      d.languages,
      d.about,
      c.id as chamber_id,
      c.name as chamber_name,
      c.address as chamber_address,
      c.landmark as chamber_landmark,
      c.city as chamber_city,
      c.district as chamber_district,
      c.state as chamber_state,
      c.pincode as chamber_pincode,
      c.lat as chamber_lat,
      c.lng as chamber_lng,
      c.phone as chamber_phone,
      public.mf_haversine_km(p_lat, p_lng, c.lat, c.lng) as distance_km,
      (v_pin is not null and c.pincode = v_pin) as pincode_match,
      s.id as schedule_id,
      s.day_of_week,
      s.session_label,
      to_char(s.start_time, 'HH12:MI AM') as start_time_label,
      to_char(s.end_time, 'HH12:MI AM') as end_time_label,
      s.start_time,
      s.end_time,
      s.slot_minutes,
      s.max_tokens,
      s.consultation_fee,
      s.platform_fee,
      s.allow_online_pay,
      s.allow_pay_at_chamber,
      s.follow_up_note,
      s.instructions
    from public.doctor_schedules s
    join public.doctors d on d.id = s.doctor_id
    join public.chambers c on c.id = s.chamber_id
    where s.is_active = true
      and d.is_active = true
      and d.admin_verified = true
      and c.is_active = true
      and (v_spec is null or v_spec = 'all' or lower(d.specialty) = v_spec)
      and (p_day is null or s.day_of_week = p_day)
      and (
        v_q is null
        or lower(d.full_name) like '%' || v_q || '%'
        or lower(d.specialty) like '%' || v_q || '%'
        or lower(d.qualification) like '%' || v_q || '%'
        or lower(c.name) like '%' || v_q || '%'
        or lower(c.address) like '%' || v_q || '%'
        or lower(c.city) like '%' || v_q || '%'
        or c.pincode like '%' || v_q || '%'
      )
      and (
        v_pin is null
        or c.pincode = v_pin
        or (p_lat is not null and p_lng is not null and c.lat is not null and c.lng is not null)
      )
  ),
  grouped as (
    select
      b.doctor_id,
      b.chamber_id,
      min(b.full_name) as full_name,
      min(b.photo_url) as photo_url,
      min(b.qualification) as qualification,
      min(b.specialty) as specialty,
      max(b.experience_years) as experience_years,
      min(b.registration_no) as registration_no,
      (array_agg(b.languages))[1] as languages,
      min(b.about) as about,
      min(b.chamber_name) as chamber_name,
      min(b.chamber_address) as chamber_address,
      min(b.chamber_landmark) as chamber_landmark,
      min(b.chamber_city) as chamber_city,
      min(b.chamber_district) as chamber_district,
      min(b.chamber_state) as chamber_state,
      min(b.chamber_pincode) as chamber_pincode,
      min(b.chamber_lat) as chamber_lat,
      min(b.chamber_lng) as chamber_lng,
      min(b.chamber_phone) as chamber_phone,
      min(b.distance_km) as distance_km,
      bool_or(b.pincode_match) as pincode_match,
      min(b.consultation_fee) as min_fee,
      bool_or(b.day_of_week = v_today_dow) as sits_today,
      jsonb_agg(
        jsonb_build_object(
          'schedule_id', b.schedule_id,
          'day_of_week', b.day_of_week,
          'session_label', b.session_label,
          'start_time', b.start_time::text,
          'end_time', b.end_time::text,
          'start_time_label', b.start_time_label,
          'end_time_label', b.end_time_label,
          'slot_minutes', b.slot_minutes,
          'max_tokens', b.max_tokens,
          'consultation_fee', b.consultation_fee,
          'platform_fee', b.platform_fee,
          'allow_online_pay', b.allow_online_pay,
          'allow_pay_at_chamber', b.allow_pay_at_chamber,
          'follow_up_note', b.follow_up_note,
          'instructions', b.instructions
        )
        order by b.day_of_week, b.start_time
      ) as schedules,
      coalesce(
        (
          select jsonb_agg(
            jsonb_build_object(
              'exception_date', e.exception_date,
              'schedule_id', e.schedule_id,
              'is_cancelled', e.is_cancelled,
              'reason', e.reason
            )
            order by e.exception_date
          )
          from public.doctor_schedule_exceptions e
          where e.doctor_id = b.doctor_id
            and e.chamber_id = b.chamber_id
            and e.exception_date >= v_today
            and e.exception_date <= v_today + 30
        ),
        '[]'::jsonb
      ) as exceptions
    from base b
    group by b.doctor_id, b.chamber_id
  )
  select coalesce(jsonb_agg(
    jsonb_build_object(
      'doctor_id', g.doctor_id,
      'chamber_id', g.chamber_id,
      'full_name', g.full_name,
      'photo_url', g.photo_url,
      'qualification', g.qualification,
      'specialty', g.specialty,
      'experience_years', g.experience_years,
      'registration_no', g.registration_no,
      'languages', g.languages,
      'about', g.about,
      'chamber_name', g.chamber_name,
      'chamber_address', g.chamber_address,
      'chamber_landmark', g.chamber_landmark,
      'chamber_city', g.chamber_city,
      'chamber_district', g.chamber_district,
      'chamber_state', g.chamber_state,
      'chamber_pincode', g.chamber_pincode,
      'chamber_lat', g.chamber_lat,
      'chamber_lng', g.chamber_lng,
      'chamber_phone', g.chamber_phone,
      'distance_km', g.distance_km,
      'pincode_match', g.pincode_match,
      'min_fee', g.min_fee,
      'sits_today', g.sits_today,
      'schedules', g.schedules,
      'exceptions', g.exceptions
    )
    order by
      g.pincode_match desc,
      g.distance_km asc nulls last,
      g.sits_today desc,
      g.full_name asc
  ), '[]'::jsonb)
  into v_result
  from grouped g;

  return v_result;
end;
$function$;

create or replace function public.get_doctor_schedule_slots(
  p_schedule_id uuid,
  p_date date
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $function$
declare
  v_sched public.doctor_schedules%rowtype;
  v_exc public.doctor_schedule_exceptions%rowtype;
  v_now_ist timestamp := (now() at time zone 'Asia/Kolkata');
  v_today date := v_now_ist::date;
  v_now_time time := v_now_ist::time;
  v_start time;
  v_end time;
  v_cursor time;
  v_token integer := 1;
  v_slots jsonb := '[]'::jsonb;
  v_booked_slots text[];
  v_label text;
  v_is_past boolean;
  v_is_booked boolean;
begin
  select * into v_sched
  from public.doctor_schedules
  where id = p_schedule_id and is_active = true;

  if not found then
    return jsonb_build_object('available', false, 'reason', 'Schedule not found or inactive.', 'slots', '[]'::jsonb);
  end if;

  if p_date is null or p_date < v_today then
    return jsonb_build_object('available', false, 'reason', 'Please choose today or an upcoming date.', 'slots', '[]'::jsonb);
  end if;

  if extract(dow from p_date)::smallint <> v_sched.day_of_week then
    return jsonb_build_object('available', false, 'reason', 'Doctor does not sit on this weekday at this chamber.', 'slots', '[]'::jsonb);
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
    return jsonb_build_object(
      'available', false,
      'reason', coalesce(nullif(btrim(v_exc.reason), ''), 'Doctor is unavailable on this date.'),
      'slots', '[]'::jsonb
    );
  end if;

  v_start := coalesce(v_exc.custom_start_time, v_sched.start_time);
  v_end := coalesce(v_exc.custom_end_time, v_sched.end_time);

  select coalesce(array_agg(b.slot_time), array[]::text[])
    into v_booked_slots
  from public.doctor_bookings b
  where b.schedule_id = p_schedule_id
    and b.appointment_date = p_date
    and b.status <> 'cancelled';

  v_cursor := v_start;
  while v_cursor < v_end and v_token <= v_sched.max_tokens loop
    v_label := to_char(v_cursor, 'HH12:MI AM');
    v_is_past := (p_date = v_today and v_cursor <= v_now_time);
    v_is_booked := (v_label = any(v_booked_slots));

    v_slots := v_slots || jsonb_build_object(
      'token_number', v_token,
      'slot_time', v_label,
      'available', (not v_is_past and not v_is_booked),
      'booked', v_is_booked,
      'past', v_is_past
    );

    v_token := v_token + 1;
    v_cursor := v_cursor + make_interval(mins => v_sched.slot_minutes);
  end loop;

  return jsonb_build_object(
    'available', true,
    'date', p_date,
    'session_label', v_sched.session_label,
    'consultation_fee', v_sched.consultation_fee,
    'platform_fee', v_sched.platform_fee,
    'total_amount', round(v_sched.consultation_fee + v_sched.platform_fee, 2),
    'max_tokens', v_sched.max_tokens,
    'booked_count', coalesce(array_length(v_booked_slots, 1), 0),
    'slots', v_slots
  );
end;
$function$;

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
  p_gateway_order_id text default null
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

  v_total := round(v_sched.consultation_fee + v_sched.platform_fee, 2);
  v_code := 'DOC-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 8));

  insert into public.doctor_bookings (
    booking_code, user_id, doctor_id, chamber_id, schedule_id,
    appointment_date, session_label, slot_time, token_number,
    patient_name, patient_age, patient_gender, patient_phone,
    symptoms, prescription_url,
    consultation_fee, platform_fee, total_amount,
    payment_method, payment_status, utr, gateway_order_id, status
  ) values (
    v_code, p_user_id, v_doc.id, v_chamber.id, v_sched.id,
    p_date, v_sched.session_label, v_slot, v_matched_token,
    v_name, p_patient_age, v_gender, v_phone,
    nullif(btrim(coalesce(p_symptoms, '')), ''), nullif(btrim(coalesce(p_prescription_url, '')), ''),
    v_sched.consultation_fee, v_sched.platform_fee, v_total,
    p_payment_method, p_payment_status, p_utr, p_gateway_order_id, 'confirmed'
  ) returning id into v_booking_id;

  return jsonb_build_object(
    'success', true,
    'booking_id', v_booking_id,
    'booking_code', v_code,
    'token_number', v_matched_token,
    'slot_time', v_slot,
    'appointment_date', p_date,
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
  p_prescription_url text default null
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
    null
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
    v_draft.gateway_order_id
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

  return jsonb_build_object('success', true, 'booking_id', v_row.id, 'status', 'cancelled');
end;
$function$;

revoke all on function public.create_doctor_chamber_booking_internal(uuid,uuid,date,text,text,integer,text,text,text,text,text,text,text,text) from public, anon, authenticated;
revoke all on function public.finalize_doctor_booking_draft(text) from public, anon, authenticated;
grant execute on function public.finalize_doctor_booking_draft(text) to service_role;

grant execute on function public.get_nearby_chamber_doctors(double precision,double precision,text,text,smallint,text) to anon, authenticated;
grant execute on function public.get_doctor_schedule_slots(uuid,date) to anon, authenticated;
grant execute on function public.book_doctor_pay_at_chamber(uuid,date,text,text,integer,text,text,text,text) to authenticated;
grant execute on function public.cancel_doctor_booking(uuid,text) to authenticated;
