alter table public.orders
  add column if not exists scheduled_delivery_at timestamptz,
  add column if not exists delivery_address_updated_at timestamptz,
  add column if not exists delivery_address_updated_by uuid references auth.users(id);

create or replace function public.lock_customer_schedule_fields()
returns trigger language plpgsql set search_path=public,pg_temp as $$
begin
  if current_user in ('authenticated','anon')
     and not public.is_admin()
     and (old.user_id=(select auth.uid())::text or old.customer_id=(select auth.uid())) then
    new.scheduled_delivery_at := old.scheduled_delivery_at;
    new.delivery_address_updated_at := old.delivery_address_updated_at;
    new.delivery_address_updated_by := old.delivery_address_updated_by;
  end if;
  return new;
end $$;
drop trigger if exists zz_lock_customer_schedule_fields on public.orders;
create trigger zz_lock_customer_schedule_fields
before update on public.orders
for each row execute function public.lock_customer_schedule_fields();

drop policy if exists order_help_customer_insert on public.order_help_requests;
create policy order_help_customer_insert on public.order_help_requests
for insert to authenticated
with check (
  customer_id=(select auth.uid())
  and request_type in ('address','date')
  and status='pending'
  and (
    (request_type='address' and length(trim(coalesce(request_data->>'address',''))) between 10 and 500)
    or
    (request_type='date'
      and coalesce(request_data->>'date','') ~ '^\\d{4}-\\d{2}-\\d{2}$'
      and coalesce(request_data->>'time','') ~ '^([01]\\d|2[0-3]):[0-5]\\d$')
  )
  and exists (
    select 1 from public.orders o
    where o.order_id=order_help_requests.order_id
      and (o.user_id=(select auth.uid())::text or o.customer_id=(select auth.uid()))
      and lower(coalesce(o.status,'')) not in ('shipped','broadcasted','picked_up','out_for_delivery','delivered','cancelled')
      and coalesce(o.delivery_partner,'') <> 'courier'
  )
);