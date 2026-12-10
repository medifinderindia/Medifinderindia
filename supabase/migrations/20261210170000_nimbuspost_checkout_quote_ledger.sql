-- Server-issued NimbusPost checkout quotes. No client writes are permitted.
create table if not exists public.nimbuspost_checkout_quotes (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  merchant_id bigint not null references public.merchants(id),
  warehouse_id uuid not null references public.merchant_warehouses(id),
  destination_pincode text not null check (destination_pincode ~ '^[1-9][0-9]{5}$'),
  product_lines jsonb not null check (jsonb_typeof(product_lines) = 'array'),
  subtotal numeric(12,2) not null check (subtotal >= 0),
  weight_kg numeric(10,3) not null check (weight_kg > 0),
  quote_amount numeric(12,2) not null check (quote_amount >= 0),
  courier_name text,
  provider text not null default 'nimbuspost' check (provider = 'nimbuspost'),
  status text not null default 'issued' check (status in ('issued','consumed','expired','cancelled')),
  expires_at timestamptz not null default (now() + interval '10 minutes'),
  consumed_at timestamptz,
  order_id text,
  created_at timestamptz not null default now(),
  constraint nimbuspost_quote_consumption_consistency check (
    (status = 'consumed' and consumed_at is not null and order_id is not null)
    or status <> 'consumed'
  )
);
create index if not exists nimbuspost_checkout_quotes_user_expiry_idx
  on public.nimbuspost_checkout_quotes(user_id, expires_at desc);
create index if not exists nimbuspost_checkout_quotes_order_idx
  on public.nimbuspost_checkout_quotes(order_id) where order_id is not null;
alter table public.nimbuspost_checkout_quotes enable row level security;
revoke all on public.nimbuspost_checkout_quotes from anon, authenticated;
grant select on public.nimbuspost_checkout_quotes to authenticated;
drop policy if exists "Users can read own NimbusPost checkout quotes" on public.nimbuspost_checkout_quotes;
create policy "Users can read own NimbusPost checkout quotes"
  on public.nimbuspost_checkout_quotes for select to authenticated
  using (user_id = auth.uid());
alter table public.orders
  add column if not exists nimbuspost_quote_id uuid references public.nimbuspost_checkout_quotes(id),
  add column if not exists merchant_warehouse_id uuid references public.merchant_warehouses(id);
