-- One-time custom prescription-order products retain their own shipping data.
alter table public.orders
  add column if not exists package_weight_kg numeric(10,3),
  add column if not exists package_length_cm numeric(10,2),
  add column if not exists package_width_cm numeric(10,2),
  add column if not exists package_height_cm numeric(10,2);

alter table public.order_items
  add column if not exists weight_kg numeric(10,3),
  add column if not exists length_cm numeric(10,2),
  add column if not exists width_cm numeric(10,2),
  add column if not exists height_cm numeric(10,2),
  add column if not exists is_custom boolean not null default false,
  add column if not exists product_snapshot jsonb not null default '{}'::jsonb;

comment on column public.order_items.weight_kg is 'Per-unit packed shipping weight in kilograms, captured at order creation.';
comment on column public.order_items.product_snapshot is 'Immutable product details captured for custom prescription order lines.';
