-- MediFinder India: merchant warehouse KYC
-- Applied to Supabase project rnpbglinkpsikeszcjcl on 2026-12-03.
create table if not exists public.merchant_warehouses (
  id uuid primary key default gen_random_uuid(),
  merchant_id bigint not null references public.merchants(id) on delete cascade,
  warehouse_name text not null,
  address text not null,
  city text not null,
  district text,
  state text not null,
  pincode text not null check (pincode ~ '^[0-9]{6}$'),
  latitude double precision,
  longitude double precision,
  proof_url text not null,
  status text not null default 'pending' check (status in ('pending','verified','rejected')),
  rejection_reason text,
  submitted_at timestamptz not null default now(),
  reviewed_at timestamptz,
  reviewed_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint merchant_warehouses_lat_lng_pair check (
    (latitude is null and longitude is null) or
    (latitude between -90 and 90 and longitude between -180 and 180)
  )
);
create index if not exists merchant_warehouses_merchant_id_idx on public.merchant_warehouses(merchant_id);
create index if not exists merchant_warehouses_status_idx on public.merchant_warehouses(status);
alter table public.merchant_warehouses enable row level security;
grant select, insert, update on public.merchant_warehouses to authenticated;
grant all on public.merchant_warehouses to service_role;

drop policy if exists merchant_warehouses_select_scoped on public.merchant_warehouses;
create policy merchant_warehouses_select_scoped on public.merchant_warehouses for select to authenticated
using ((select public.is_admin()) or exists (
  select 1 from public.merchants m where m.id=merchant_warehouses.merchant_id
  and (m.auth_user_id=(select auth.uid()) or m.email=(select auth.email()))
));
drop policy if exists merchant_warehouses_insert_owner on public.merchant_warehouses;
create policy merchant_warehouses_insert_owner on public.merchant_warehouses for insert to authenticated
with check (status='pending' and rejection_reason is null and reviewed_at is null and reviewed_by is null
  and exists (select 1 from public.merchants m where m.id=merchant_warehouses.merchant_id
  and (m.auth_user_id=(select auth.uid()) or m.email=(select auth.email()))));
drop policy if exists merchant_warehouses_update_scoped on public.merchant_warehouses;
create policy merchant_warehouses_update_scoped on public.merchant_warehouses for update to authenticated
using ((select public.is_admin()) or exists (
  select 1 from public.merchants m where m.id=merchant_warehouses.merchant_id
  and (m.auth_user_id=(select auth.uid()) or m.email=(select auth.email()))
))
with check ((select public.is_admin()) or exists (
  select 1 from public.merchants m where m.id=merchant_warehouses.merchant_id
  and (m.auth_user_id=(select auth.uid()) or m.email=(select auth.email()))
));

create or replace function public.guard_merchant_warehouse_review_fields()
returns trigger language plpgsql set search_path=''
as $$
declare
  is_resubmission boolean;
begin
  is_resubmission := old.status='rejected' and new.status='pending'
    and new.rejection_reason is null and new.reviewed_at is null and new.reviewed_by is null;
  if not public.is_admin() then
    if old.status = 'verified' then
      raise exception 'Verified warehouses are locked. Add another warehouse or contact support.';
    end if;
    if not is_resubmission and (
      new.status is distinct from old.status
      or new.reviewed_at is distinct from old.reviewed_at
      or new.reviewed_by is distinct from old.reviewed_by
      or new.rejection_reason is distinct from old.rejection_reason
    ) then
      raise exception 'Only an administrator can verify or reject a warehouse';
    end if;
  end if;
  new.updated_at=now();
  return new;
end;
$$;
drop trigger if exists merchant_warehouses_guard_review on public.merchant_warehouses;
create trigger merchant_warehouses_guard_review before update on public.merchant_warehouses
for each row execute function public.guard_merchant_warehouse_review_fields();
