create table if not exists public.sponsored_banner_ads (
  id uuid primary key default gen_random_uuid(),
  merchant_id bigint not null references public.merchants(id) on delete cascade,
  auth_user_id uuid not null,
  product_id bigint not null references public.medicines(id) on delete cascade,
  image_url text not null,
  title text not null,
  amount numeric(10,2) not null default 20 check (amount = 20),
  status text not null default 'pending_payment' check (status in ('pending_payment','gateway_opened','active','expired','failed')),
  gateway_order_id text unique,
  gateway_amount numeric(10,2),
  payment_url text,
  verified_at timestamptz,
  starts_at timestamptz,
  expires_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists sponsored_banner_ads_public_active_idx
  on public.sponsored_banner_ads(status, expires_at) where status='active';
create index if not exists sponsored_banner_ads_merchant_idx
  on public.sponsored_banner_ads(merchant_id, created_at desc);
create unique index if not exists sponsored_banner_ads_one_active_per_product
  on public.sponsored_banner_ads(product_id) where status='active';
alter table public.sponsored_banner_ads enable row level security;
drop policy if exists sponsored_banner_ads_public_active_read on public.sponsored_banner_ads;
create policy sponsored_banner_ads_public_active_read on public.sponsored_banner_ads
  for select to anon, authenticated
  using (status='active' and expires_at > now());
drop policy if exists sponsored_banner_ads_merchant_read on public.sponsored_banner_ads;
create policy sponsored_banner_ads_merchant_read on public.sponsored_banner_ads
  for select to authenticated
  using (merchant_is_current_user(merchant_id));
grant select on public.sponsored_banner_ads to anon, authenticated;

insert into storage.buckets (id,name,public,file_size_limit,allowed_mime_types)
values ('sponsored-banners','sponsored-banners',true,5242880,array['image/jpeg','image/png','image/webp'])
on conflict (id) do update set public=true,file_size_limit=5242880,allowed_mime_types=array['image/jpeg','image/png','image/webp'];
drop policy if exists sponsored_banners_public_read on storage.objects;
create policy sponsored_banners_public_read on storage.objects for select to public
using (bucket_id='sponsored-banners');
drop policy if exists sponsored_banners_merchant_upload on storage.objects;
create policy sponsored_banners_merchant_upload on storage.objects for insert to authenticated
with check (bucket_id='sponsored-banners' and (storage.foldername(name))[1]=(select auth.uid())::text);
