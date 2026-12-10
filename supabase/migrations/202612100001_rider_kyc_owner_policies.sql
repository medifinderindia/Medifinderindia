-- Rider KYC owner access + admin review access.
-- KYC files are stored privately in rider-documents; DB columns contain object paths, not public URLs.
insert into storage.buckets (id, name, public)
values ('rider-documents', 'rider-documents', false)
on conflict (id) do update set public = false;

drop policy if exists rider_kyc_application_select_own on public.rider_kyc_application;
drop policy if exists rider_kyc_application_insert_own on public.rider_kyc_application;
drop policy if exists rider_kyc_application_update_own on public.rider_kyc_application;
drop policy if exists rider_kyc_application_admin_all on public.rider_kyc_application;

create policy rider_kyc_application_select_own
on public.rider_kyc_application for select to authenticated
using (exists (select 1 from public.riders r where r.id = rider_kyc_application.rider_id and r.auth_user_id = (select auth.uid())));

create policy rider_kyc_application_insert_own
on public.rider_kyc_application for insert to authenticated
with check (exists (select 1 from public.riders r where r.id = rider_kyc_application.rider_id and r.auth_user_id = (select auth.uid())));

create policy rider_kyc_application_update_own
on public.rider_kyc_application for update to authenticated
using (exists (select 1 from public.riders r where r.id = rider_kyc_application.rider_id and r.auth_user_id = (select auth.uid())))
with check (exists (select 1 from public.riders r where r.id = rider_kyc_application.rider_id and r.auth_user_id = (select auth.uid())));

create policy rider_kyc_application_admin_all
on public.rider_kyc_application for all to authenticated
using ((select public.is_admin()))
with check ((select public.is_admin()));

-- Private object access: riders can upload/read/replace only inside their own rider_docs/<rider_id>/ folder.
drop policy if exists rider_kyc_storage_select_own_or_admin on storage.objects;
drop policy if exists rider_kyc_storage_insert_own on storage.objects;
drop policy if exists rider_kyc_storage_update_own on storage.objects;

create policy rider_kyc_storage_select_own_or_admin
on storage.objects for select to authenticated
using (
  bucket_id = 'rider-documents'
  and (
    (select public.is_admin())
    or exists (
      select 1 from public.riders r
      where r.id::text = (storage.foldername(name))[2]
        and r.auth_user_id = (select auth.uid())
        and (storage.foldername(name))[1] = 'rider_docs'
    )
  )
);

create policy rider_kyc_storage_insert_own
on storage.objects for insert to authenticated
with check (
  bucket_id = 'rider-documents'
  and (storage.foldername(name))[1] = 'rider_docs'
  and exists (
    select 1 from public.riders r
    where r.id::text = (storage.foldername(name))[2]
      and r.auth_user_id = (select auth.uid())
  )
);

create policy rider_kyc_storage_update_own
on storage.objects for update to authenticated
using (
  bucket_id = 'rider-documents'
  and (storage.foldername(name))[1] = 'rider_docs'
  and exists (
    select 1 from public.riders r
    where r.id::text = (storage.foldername(name))[2]
      and r.auth_user_id = (select auth.uid())
  )
)
with check (
  bucket_id = 'rider-documents'
  and (storage.foldername(name))[1] = 'rider_docs'
  and exists (
    select 1 from public.riders r
    where r.id::text = (storage.foldername(name))[2]
      and r.auth_user_id = (select auth.uid())
  )
);
