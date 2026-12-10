-- Rider KYC private storage setup.
-- The rider_kyc_application table already has rider-owner and admin RLS policies.
-- Do not recreate or broaden those existing table policies here.
-- KYC file columns store private object paths; admin.js creates short-lived signed URLs.

insert into storage.buckets (id, name, public)
values ('rider-documents', 'rider-documents', false)
on conflict (id) do update set public = false;

-- Riders can read their own KYC files; admins can read files for review.
drop policy if exists rider_kyc_storage_select_own_or_admin on storage.objects;
create policy rider_kyc_storage_select_own_or_admin
on storage.objects for select to authenticated
using (
  bucket_id = 'rider-documents'
  and (
    (select public.is_admin())
    or exists (
      select 1
      from public.riders r
      where r.id::text = (storage.foldername(name))[2]
        and r.auth_user_id = (select auth.uid())
        and (storage.foldername(name))[1] = 'rider_docs'
    )
  )
);

-- A rider may upload only into rider_docs/<their numeric rider id>/...
drop policy if exists rider_kyc_storage_insert_own on storage.objects;
create policy rider_kyc_storage_insert_own
on storage.objects for insert to authenticated
with check (
  bucket_id = 'rider-documents'
  and (storage.foldername(name))[1] = 'rider_docs'
  and exists (
    select 1
    from public.riders r
    where r.id::text = (storage.foldername(name))[2]
      and r.auth_user_id = (select auth.uid())
  )
);

-- Allow a rider to replace their own object when an upload is retried.
drop policy if exists rider_kyc_storage_update_own on storage.objects;
create policy rider_kyc_storage_update_own
on storage.objects for update to authenticated
using (
  bucket_id = 'rider-documents'
  and (storage.foldername(name))[1] = 'rider_docs'
  and exists (
    select 1
    from public.riders r
    where r.id::text = (storage.foldername(name))[2]
      and r.auth_user_id = (select auth.uid())
  )
)
with check (
  bucket_id = 'rider-documents'
  and (storage.foldername(name))[1] = 'rider_docs'
  and exists (
    select 1
    from public.riders r
    where r.id::text = (storage.foldername(name))[2]
      and r.auth_user_id = (select auth.uid())
  )
);
