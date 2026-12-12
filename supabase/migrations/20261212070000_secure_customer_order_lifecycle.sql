
-- MediFinder customer order lifecycle hardening
-- Customers are identified by Auth UID, never by a possibly-empty email field.

drop policy if exists orders_upd on public.orders;
create policy orders_upd on public.orders
for update to authenticated
using (
  public.is_admin()
  or user_id = (select auth.uid())::text
  or customer_id = (select auth.uid())
  or user_email = (select auth.email())
  or merchant_id in (select m.id from public.merchants m where m.auth_user_id=(select auth.uid()) or m.email=(select auth.email()))
  or rider_id in (select r.id from public.riders r where r.auth_user_id=(select auth.uid()) or r.email=(select auth.email()))
)
with check (
  public.is_admin()
  or user_id = (select auth.uid())::text
  or customer_id = (select auth.uid())
  or user_email = (select auth.email())
  or merchant_id in (select m.id from public.merchants m where m.auth_user_id=(select auth.uid()) or m.email=(select auth.email()))
  or rider_id in (select r.id from public.riders r where r.auth_user_id=(select auth.uid()) or r.email=(select auth.email()))
);

create or replace function public.orders_update_guard()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $function$
declare
  v_cust boolean;
  v_is_cod boolean;
begin
  v_is_cod := lower(coalesce(nullif(old.payment_mode, ''), old.payment_method, '')) ~ '(cod|cash)';

  if current_user in ('authenticated','anon') and not public.is_admin() then
    if not v_is_cod
       and old.payment_verification_status in ('pending','rejected')
       and new.status is distinct from old.status
       and lower(coalesce(new.status,'')) <> 'cancelled' then
      raise exception 'Payment is not verified yet - admin approval is required first';
    end if;

    v_cust := (
      old.user_id = (select auth.uid())::text
      or old.customer_id = (select auth.uid())
      or (auth.email() is not null and lower(coalesce(old.user_email,'')) = lower(auth.email()))
    ) and not public.is_merchant_user() and not public.is_rider_user();

    if v_cust then
      if new.status is distinct from old.status
         and not (lower(coalesce(new.status,'')) = 'cancelled'
                  and lower(coalesce(old.status,'')) in ('pending','accepted')) then
        raise exception 'This order can no longer be cancelled at its current stage';
      end if;

      new.merchant_id := old.merchant_id;
      new.rider_id := old.rider_id;
      new.customer_id := old.customer_id;
      new.user_id := old.user_id;
      new.user_email := old.user_email;
      new.items := old.items;
      new.items_text := old.items_text;
      new.items_img := old.items_img;
      new.payment_mode := old.payment_mode;
      new.payment_method := old.payment_method;
      new.payment_status := old.payment_status;
      new.payment_utr := old.payment_utr;
      new.payment_note := old.payment_note;
      new.payment_verification_status := old.payment_verification_status;
      new.payment_verified_at := old.payment_verified_at;
      new.payment_verified_by := old.payment_verified_by;
      new.total_bill := old.total_bill;
      new.total_amount := old.total_amount;
      new.total := old.total;
      new.final_amount := old.final_amount;
      new.delivery_fee := old.delivery_fee;
      new.delivery_charge := old.delivery_charge;
      new.tax := old.tax;
      new.discount := old.discount;
      new.shipping_fee := old.shipping_fee;
      new.platform_fee := old.platform_fee;
      new.processing_fee := old.processing_fee;
      new.cod_fee := old.cod_fee;
      new.coupon_code := old.coupon_code;
      new.delivery_speed := old.delivery_speed;
      new.delivery_speed_fee := old.delivery_speed_fee;
      new.delivery_partner := old.delivery_partner;
      new.courier_name := old.courier_name;
      new.courier_tracking := old.courier_tracking;
      new.courier_provider := old.courier_provider;
      new.courier_shipment_id := old.courier_shipment_id;
      new.courier_order_id := old.courier_order_id;
      new.delivery_secure_code := old.delivery_secure_code;
      new.customer_otp := old.customer_otp;
      new.delivered_at := old.delivered_at;
      new.rx_verified := old.rx_verified;
      new.prescription_verified := old.prescription_verified;
      new.rider_lat := old.rider_lat;
      new.rider_lon := old.rider_lon;
      new.rider_pickup_stage := old.rider_pickup_stage;
      new.pickup_deadline_at := old.pickup_deadline_at;
      new.razorpay_payment_id := old.razorpay_payment_id;
      new.customer_address := old.customer_address;
      new.address := old.address;
      new.delivery_address := old.delivery_address;
      new.customer_phone := old.customer_phone;
      new.user_phone := old.user_phone;
      new.date_string := old.date_string;
      new.notes := old.notes;
      if lower(coalesce(new.status,'')) <> 'cancelled' then
        new.cancellation_reason := old.cancellation_reason;
        new.cancellation_note := old.cancellation_note;
      end if;
    end if;
  end if;
  return new;
end
$function$;

create or replace function public.cancel_my_order(p_order_id text, p_reason text default 'Cancelled by user')
returns jsonb
language plpgsql
security invoker
set search_path = public, pg_temp
as $function$
declare
  v_order public.orders%rowtype;
begin
  if (select auth.uid()) is null then
    raise exception 'Please sign in to cancel this order';
  end if;

  select * into v_order
  from public.orders
  where order_id = p_order_id
    and (user_id = (select auth.uid())::text or customer_id = (select auth.uid()))
  for update;

  if not found then
    raise exception 'Order not found for this account';
  end if;

  if lower(coalesce(v_order.status,'')) = 'cancelled' then
    return jsonb_build_object('ok', true, 'already_cancelled', true, 'order', to_jsonb(v_order));
  end if;

  if lower(coalesce(v_order.status,'')) not in ('pending','accepted') then
    raise exception 'This order can no longer be cancelled at its current stage';
  end if;

  update public.orders
  set status = 'cancelled',
      cancellation_reason = left(coalesce(nullif(trim(p_reason),''),'Cancelled by user'),250)
  where id = v_order.id
  returning * into v_order;

  return jsonb_build_object('ok', true, 'already_cancelled', false, 'order', to_jsonb(v_order));
end
$function$;

revoke all on function public.cancel_my_order(text,text) from public, anon;
grant execute on function public.cancel_my_order(text,text) to authenticated;

-- Order change requests are requests for approval, never direct customer edits.
drop policy if exists order_help_customer_select on public.order_help_requests;
drop policy if exists order_help_customer_insert on public.order_help_requests;
drop policy if exists order_help_admin_select on public.order_help_requests;
drop policy if exists order_help_admin_update on public.order_help_requests;
create policy order_help_customer_select on public.order_help_requests
for select to authenticated
using (
  exists (
    select 1 from public.orders o
    where o.order_id = order_help_requests.order_id
      and (o.user_id = (select auth.uid())::text or o.customer_id = (select auth.uid()))
  )
);
create policy order_help_customer_insert on public.order_help_requests
for insert to authenticated
with check (
  customer_id = (select auth.uid())
  and request_type in ('address','date')
  and status = 'pending'
  and exists (
    select 1 from public.orders o
    where o.order_id = order_help_requests.order_id
      and (o.user_id = (select auth.uid())::text or o.customer_id = (select auth.uid()))
      and lower(coalesce(o.status,'')) not in ('shipped','broadcasted','picked_up','out_for_delivery','delivered','cancelled')
      and coalesce(o.delivery_partner,'') <> 'courier'
  )
);
create policy order_help_admin_select on public.order_help_requests
for select to authenticated using (public.is_admin());
create policy order_help_admin_update on public.order_help_requests
for update to authenticated using (public.is_admin()) with check (public.is_admin());
create unique index if not exists order_help_one_pending_change_per_type
on public.order_help_requests(order_id, request_type)
where status='pending' and request_type in ('address','date');

-- Return requests must belong to the authenticated customer, a delivered order,
-- an actual order item and the product's configured return/exchange window.
drop policy if exists ret_ins on public.returns;
create policy ret_ins on public.returns
for insert to authenticated
with check (
  customer_id = (select auth.uid())::text
  and medicine_id is not null
  and window_closes_at is not null
  and window_closes_at > now()
  and exists (
    select 1
    from public.orders o
    join public.order_items oi on oi.order_id=o.order_id and oi.medicine_id=returns.medicine_id
    join public.medicines m on m.id=returns.medicine_id
    where o.order_id=returns.order_id
      and (o.user_id=(select auth.uid())::text or o.customer_id=(select auth.uid()))
      and lower(coalesce(o.status,''))='delivered'
      and o.delivered_at is not null
      and oi.quantity >= returns.quantity
      and coalesce(m.is_rx,false)=false
      and lower(coalesce(m.prescription_req,'')) not in ('yes','true','required')
      and (
        (returns.request_type='return' and coalesce(m.is_returnable,false)=true
          and now() <= o.delivered_at + make_interval(days => coalesce(m.return_window_days,0)))
        or
        (returns.request_type='exchange' and coalesce(m.is_exchangeable,false)=true
          and now() <= o.delivered_at + make_interval(days => coalesce(m.exchange_window_days,0)))
      )
  )
);
create unique index if not exists returns_one_active_request_per_item_type
on public.returns(order_id, medicine_id, request_type)
where medicine_id is not null
  and status not in ('rejected','declined','completed','refunded');

-- Deduplicate old cancellation artefacts before enforcing one record per order.
with ranked as (
  select ctid, row_number() over (partition by order_id order by created_at desc, id desc) as rn
  from public.cancelled_orders
  where order_id is not null
)
delete from public.cancelled_orders c using ranked r
where c.ctid=r.ctid and r.rn>1;

create unique index if not exists cancelled_orders_order_id_uidx
on public.cancelled_orders(order_id) where order_id is not null;

-- The order status trigger is the sole source of customer cancellation notices.
-- Remove old false duplicate notices created by the previous client-side flow.
delete from public.notifications
where order_id in ('ORD-MXJAN427IWOM','ORD-MXJAR5WW91T5')
  and lower(coalesce(title,''))='order cancelled'
  and type='cancelled'
  and exists (
    select 1 from public.orders o
    where o.order_id=notifications.order_id
      and lower(coalesce(o.status,'')) <> 'cancelled'
  );

create unique index if not exists notifications_one_order_cancelled_per_user
on public.notifications(user_id, order_id)
where user_id is not null and order_id is not null
  and lower(coalesce(title,''))='order cancelled';
