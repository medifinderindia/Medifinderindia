-- Partner COD collection and remittance ledger.
-- A partner records cash only after the related COD booking is completed.
-- The amount and partner ownership are re-derived from the source booking in the trigger;
-- clients cannot choose an arbitrary amount or another partner's booking.

-- Distinguish COD from legacy unpaid ambulance payments.
alter table public.ambulance_bookings
  add column if not exists payment_method text;
do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid='public.ambulance_bookings'::regclass
      and conname='ambulance_bookings_payment_method_check'
  ) then
    alter table public.ambulance_bookings
      add constraint ambulance_bookings_payment_method_check
      check (payment_method is null or payment_method in ('cod','online'));
  end if;
end $$;

create table if not exists public.partner_cod_remittances (
  id uuid primary key default gen_random_uuid(),
  service_type text not null check (service_type in ('rider_order','nurse_booking','ambulance_booking','lab_booking')),
  booking_id uuid not null,
  booking_ref text not null,
  partner_id text not null,
  partner_auth_user_id uuid not null,
  partner_name text not null,
  amount numeric(12,2) not null check (amount > 0),
  currency text not null default 'INR' check (currency = 'INR'),
  collection_status text not null default 'collected' check (collection_status = 'collected'),
  collected_at timestamptz not null default now(),
  remittance_status text not null default 'due' check (remittance_status in ('due','submitted','verified','rejected')),
  remittance_amount numeric(12,2),
  remittance_reference text,
  remittance_proof_path text,
  submitted_at timestamptz,
  verified_at timestamptz,
  verified_by uuid,
  admin_note text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (service_type, booking_id),
  check (remittance_amount is null or remittance_amount >= 0)
);

create index if not exists partner_cod_remittances_status_idx
  on public.partner_cod_remittances (remittance_status, collected_at desc);
create index if not exists partner_cod_remittances_partner_idx
  on public.partner_cod_remittances (partner_auth_user_id, collected_at desc);
create unique index if not exists partner_cod_remittances_transfer_ref_unique
  on public.partner_cod_remittances (lower(remittance_reference))
  where remittance_reference is not null and remittance_status in ('submitted','verified');

alter table public.partner_cod_remittances enable row level security;
revoke all on public.partner_cod_remittances from anon;
grant select, insert, update on public.partner_cod_remittances to authenticated;

drop policy if exists partner_cod_remittances_read_owner_or_admin on public.partner_cod_remittances;
create policy partner_cod_remittances_read_owner_or_admin
  on public.partner_cod_remittances for select to authenticated
  using (public.is_admin() or partner_auth_user_id = (select auth.uid()));

drop policy if exists partner_cod_remittances_insert_owner on public.partner_cod_remittances;
create policy partner_cod_remittances_insert_owner
  on public.partner_cod_remittances for insert to authenticated
  with check (partner_auth_user_id = (select auth.uid()));

drop policy if exists partner_cod_remittances_update_owner_or_admin on public.partner_cod_remittances;
create policy partner_cod_remittances_update_owner_or_admin
  on public.partner_cod_remittances for update to authenticated
  using (public.is_admin() or partner_auth_user_id = (select auth.uid()))
  with check (public.is_admin() or (partner_auth_user_id = (select auth.uid()) and remittance_status = 'submitted'));

create or replace function public.guard_partner_cod_remittance()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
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

    if new.service_type = 'rider_order' then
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

    if v_owner is null or v_owner <> v_uid then raise exception 'You are not assigned to this booking'; end if;
    if v_booking_status not in ('delivered','completed') then raise exception 'COD can be recorded only after the booking is completed'; end if;
    if new.service_type = 'ambulance_booking' then
      if v_method <> 'cod' then raise exception 'This ambulance booking is not marked for COD collection'; end if;
    elsif v_method not in ('cod','cash','cash on delivery') then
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

drop trigger if exists partner_cod_remittance_guard on public.partner_cod_remittances;
create trigger partner_cod_remittance_guard
before insert or update on public.partner_cod_remittances
for each row execute function public.guard_partner_cod_remittance();

comment on table public.partner_cod_remittances is
  'Cash collected by assigned delivery/service partners from customers and later remitted to MediFinder India. This is company receivable, not partner earnings.';

-- Admin finance view listens for COD collection and remittance updates.
do $$
begin
  if exists (select 1 from pg_publication where pubname='supabase_realtime')
     and not exists (
       select 1 from pg_publication_tables
       where pubname='supabase_realtime' and schemaname='public' and tablename='partner_cod_remittances'
     ) then
    alter publication supabase_realtime add table public.partner_cod_remittances;
  end if;
end $$;
