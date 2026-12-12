drop index if exists public.cancelled_orders_order_id_uidx;
create unique index cancelled_orders_order_id_uidx on public.cancelled_orders(order_id);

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
      and o.courier_shipment_id is null
      and o.courier_order_id is null
  )
);