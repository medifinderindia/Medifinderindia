-- COD collections received by delivery/service partners and remitted to MediFinder India.
-- Apply this migration before enabling the partner COD collection panels.
create table if not exists public.partner_cod_remittances (
  id uuid primary key default gen_random_uuid(),
  service_type text not null check (service_type in ('rider_order','nurse_booking','ambulance_booking','lab_booking')),
  booking_id uuid not null,
  booking_ref text not null,
  partner_auth_user_id uuid not null references auth.users(id) on delete restrict,
  amount numeric(12,2) not null check (amount > 0),
  partner_id text,
  partner_name text not null default 'Service Partner',
  remittance_status text not null default 'due' check (remittance_status in ('due','submitted','verified','rejected')),
  remittance_amount numeric(12,2) not null default 0 check (remittance_amount >= 0),
  remittance_reference text,
  collected_at timestamptz not null default now(),
  submitted_at timestamptz,
  verified_at timestamptz,
  verified_by uuid references auth.users(id),
  admin_note text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique(service_type, booking_id)
);

create index if not exists partner_cod_remittances_partner_status_idx
  on public.partner_cod_remittances(partner_auth_user_id, remittance_status, collected_at desc);
create index if not exists partner_cod_remittances_status_idx
  on public.partner_cod_remittances(remittance_status, collected_at desc);

create or replace function public.is_active_mf_admin()
returns boolean
language sql
stable
security definer
set search_path = public, auth
as $$
  select exists (
    select 1 from public.admins a
    where a.auth_user_id = auth.uid()
      and coalesce(lower(a.status),'active') = 'active'
  );
$$;

create or replace function public.can_record_partner_cod(
  p_service_type text, p_booking_id uuid, p_user_id uuid
)
returns boolean
language plpgsql
stable
security definer
set search_path = public, auth
as $$
begin
  if p_user_id is null or p_user_id <> auth.uid() then return false; end if;
  if p_service_type = 'rider_order' then
    return exists (
      select 1 from public.orders o
      join public.riders r on r.id = o.rider_id
      where o.id = p_booking_id and r.auth_user_id = p_user_id
        and lower(coalesce(o.status,'')) in ('delivered','completed')
        and (position('cod' in lower(coalesce(o.payment_method,''))) > 0
          or position('cod' in lower(coalesce(o.payment_mode,''))) > 0
          or position('cash' in lower(coalesce(o.payment_method,''))) > 0
          or position('cash' in lower(coalesce(o.payment_mode,''))) > 0)
    );
  elsif p_service_type = 'nurse_booking' then
    return exists (
      select 1 from public.nurse_bookings b
      join public.nurses n on n.id = b.nurse_id
      where b.id = p_booking_id and n.auth_user_id = p_user_id
        and b.completed_at is not null
        and (position('cod' in lower(coalesce(b.payment_method,''))) > 0
          or position('cash' in lower(coalesce(b.payment_method,''))) > 0
          or position('cod' in lower(coalesce(b.payment_status,''))) > 0
          or position('unpaid' in lower(coalesce(b.payment_status,''))) > 0
          or position('pending' in lower(coalesce(b.payment_status,''))) > 0)
    );
  elsif p_service_type = 'ambulance_booking' then
    return exists (
      select 1 from public.ambulance_bookings b
      join public.ambulance_drivers d on d.id = b.driver_id
      where b.id = p_booking_id and d.auth_user_id = p_user_id
        and lower(coalesce(b.status,'')) = 'completed'
        and (position('cod' in lower(coalesce(b.payment_status,''))) > 0
          or position('cash' in lower(coalesce(b.payment_status,''))) > 0
          or position('unpaid' in lower(coalesce(b.payment_status,''))) > 0)
    );
  elsif p_service_type = 'lab_booking' then
    return exists (
      select 1 from public.lab_bookings b
      join public.sample_collectors c on c.id = b.collector_id
      where b.id = p_booking_id and c.auth_user_id = p_user_id
        and (b.completed_at is not null or lower(coalesce(b.status,'')) in ('completed','complete'))
        and (position('cod' in lower(coalesce(b.payment_method,''))) > 0
          or position('cash' in lower(coalesce(b.payment_method,''))) > 0
          or position('cod' in lower(coalesce(b.payment_mode,''))) > 0
          or position('cash' in lower(coalesce(b.payment_mode,''))) > 0
          or position('unpaid' in lower(coalesce(b.payment_status,''))) > 0
          or position('pending' in lower(coalesce(b.payment_status,''))) > 0)
    );
  end if;
  return false;
end;
$$;

create or replace function public.prepare_partner_cod_remittance()
returns trigger
language plpgsql
security definer
set search_path = public, auth
as $$
declare v_amount numeric(12,2); v_ref text; v_partner_id text; v_partner_name text;
begin
  if tg_op = 'INSERT' then
    if not public.can_record_partner_cod(new.service_type,new.booking_id,new.partner_auth_user_id) then
      raise exception 'This completed COD booking is not assigned to your partner account.';
    end if;
    if new.service_type = 'rider_order' then
      select coalesce(nullif(o.final_amount,0),nullif(o.total_amount,0),nullif(o.total,0),0),
             coalesce(nullif(o.order_id,''),'ORDER-'||left(o.id::text,8)),r.id::text,coalesce(nullif(r.full_name,''),nullif(r.name,''),'Rider')
        into v_amount,v_ref,v_partner_id,v_partner_name from public.orders o join public.riders r on r.id=o.rider_id where o.id=new.booking_id;
    elsif new.service_type = 'nurse_booking' then
      select coalesce(b.total_amount,0),'NURSE-'||left(b.id::text,8),n.id::text,coalesce(nullif(n.name,''),'Nurse')
        into v_amount,v_ref,v_partner_id,v_partner_name from public.nurse_bookings b join public.nurses n on n.id=b.nurse_id where b.id=new.booking_id;
    elsif new.service_type = 'ambulance_booking' then
      select coalesce(nullif(b.fare_final,0),b.fare_estimate,0),'AMB-'||left(b.id::text,8),d.id::text,coalesce(nullif(d.driver_name,''),'Ambulance Driver')
        into v_amount,v_ref,v_partner_id,v_partner_name from public.ambulance_bookings b join public.ambulance_drivers d on d.id=b.driver_id where b.id=new.booking_id;
    elsif new.service_type = 'lab_booking' then
      select coalesce(b.test_price,0),coalesce(nullif(b.booking_id,''),'LAB-'||left(b.id::text,8)),c.id::text,coalesce(nullif(c.full_name,''),'Sample Collector')
        into v_amount,v_ref,v_partner_id,v_partner_name from public.lab_bookings b join public.sample_collectors c on c.id=b.collector_id where b.id=new.booking_id;
    end if;
    if coalesce(v_amount,0) <= 0 then raise exception 'COD collection amount is missing or invalid.'; end if;
    new.amount:=round(v_amount,2);
    new.remittance_amount:=round(v_amount,2);
    new.booking_ref:=v_ref;
    new.partner_id:=v_partner_id;
    new.partner_name:=v_partner_name;
    new.partner_auth_user_id:=auth.uid();
    new.remittance_status:='due';
    new.remittance_reference:=null;
    new.submitted_at:=null;
    new.verified_at:=null;
    new.verified_by:=null;
    new.created_at:=now();
    new.updated_at:=now();
    return new;
  end if;

  if public.is_active_mf_admin() then
    if new.remittance_status='verified' and old.remittance_status<>'verified' then
      new.verified_at:=coalesce(new.verified_at,now());
      new.verified_by:=auth.uid();
    end if;
    new.updated_at:=now();
    return new;
  end if;

  if auth.uid() is distinct from old.partner_auth_user_id
     or old.remittance_status not in ('due','rejected')
     or new.service_type is distinct from old.service_type
     or new.booking_id is distinct from old.booking_id
     or new.booking_ref is distinct from old.booking_ref
     or new.partner_auth_user_id is distinct from old.partner_auth_user_id
     or new.amount is distinct from old.amount
     or new.remittance_status is distinct from old.remittance_status
     or new.verified_at is distinct from old.verified_at
     or new.verified_by is distinct from old.verified_by
     or new.admin_note is distinct from old.admin_note
     or new.collected_at is distinct from old.collected_at
     or (new.remittance_reference is null or length(trim(new.remittance_reference)) < 4) then
    raise exception 'Partners may only submit a transfer reference for their own COD collection.';
  end if;
  new.remittance_reference:=left(trim(new.remittance_reference),100);
  new.remittance_status:='submitted';
  new.remittance_amount:=new.amount;
  new.submitted_at:=now();
  new.updated_at:=now();
  return new;
end;
$$;

drop trigger if exists trg_prepare_partner_cod_remittance on public.partner_cod_remittances;
create trigger trg_prepare_partner_cod_remittance
before insert or update on public.partner_cod_remittances
for each row execute function public.prepare_partner_cod_remittance();

alter table public.partner_cod_remittances enable row level security;
drop policy if exists partner_cod_remittances_select_owner_or_admin on public.partner_cod_remittances;
create policy partner_cod_remittances_select_owner_or_admin
on public.partner_cod_remittances for select to authenticated
using (partner_auth_user_id = auth.uid() or public.is_active_mf_admin());

drop policy if exists partner_cod_remittances_insert_owner on public.partner_cod_remittances;
create policy partner_cod_remittances_insert_owner
on public.partner_cod_remittances for insert to authenticated
with check (
  partner_auth_user_id = auth.uid()
  and public.can_record_partner_cod(service_type,booking_id,auth.uid())
);

drop policy if exists partner_cod_remittances_update_owner_or_admin on public.partner_cod_remittances;
create policy partner_cod_remittances_update_owner_or_admin
on public.partner_cod_remittances for update to authenticated
using (partner_auth_user_id = auth.uid() or public.is_active_mf_admin())
with check (partner_auth_user_id = auth.uid() or public.is_active_mf_admin());

grant select, insert, update on public.partner_cod_remittances to authenticated;
grant execute on function public.can_record_partner_cod(text,uuid,uuid) to authenticated;
grant execute on function public.is_active_mf_admin() to authenticated;

-- Enable admin live refresh when the project's Supabase Realtime publication is present.
do $
begin
  if exists (select 1 from pg_publication where pubname='supabase_realtime')
     and not exists (
       select 1 from pg_publication_tables
       where pubname='supabase_realtime' and schemaname='public' and tablename='partner_cod_remittances'
     ) then
    alter publication supabase_realtime add table public.partner_cod_remittances;
  end if;
end $;
