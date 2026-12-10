-- Restrict rider KYC applications to the authenticated rider who owns the rider row.
-- Upsert requires SELECT + INSERT + UPDATE policies on this RLS-enabled table.
drop policy if exists rider_kyc_application_select_own on public.rider_kyc_application;
drop policy if exists rider_kyc_application_insert_own on public.rider_kyc_application;
drop policy if exists rider_kyc_application_update_own on public.rider_kyc_application;

create policy rider_kyc_application_select_own
on public.rider_kyc_application
for select
to authenticated
using (
  exists (
    select 1
    from public.riders r
    where r.id = rider_kyc_application.rider_id
      and r.auth_user_id = (select auth.uid())
  )
);

create policy rider_kyc_application_insert_own
on public.rider_kyc_application
for insert
to authenticated
with check (
  exists (
    select 1
    from public.riders r
    where r.id = rider_kyc_application.rider_id
      and r.auth_user_id = (select auth.uid())
  )
);

create policy rider_kyc_application_update_own
on public.rider_kyc_application
for update
to authenticated
using (
  exists (
    select 1
    from public.riders r
    where r.id = rider_kyc_application.rider_id
      and r.auth_user_id = (select auth.uid())
  )
)
with check (
  exists (
    select 1
    from public.riders r
    where r.id = rider_kyc_application.rider_id
      and r.auth_user_id = (select auth.uid())
  )
);
