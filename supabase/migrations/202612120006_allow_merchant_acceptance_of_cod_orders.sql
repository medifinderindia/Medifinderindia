-- Applied to MediFinder India Supabase project rnpbglinkpsikeszcjcl on 2026-12-12.
-- COD orders do not require gateway verification before merchant acceptance.
-- Online orders with pending/rejected verification remain blocked.

create or replace function public.orders_update_guard()
returns trigger
language plpgsql
set search_path to 'public', 'pg_temp'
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
       and coalesce(new.status,'') <> 'cancelled' then
      raise exception 'Payment is not verified yet - admin approval is required first';
    end if;

    v_cust := auth.email() is not null
              and lower(coalesce(old.user_email,'')) = lower(auth.email())
              and not public.is_merchant_user()
              and not public.is_rider_user();
    if v_cust then
      if new.status is distinct from old.status
         and not (new.status = 'cancelled' and old.status not in ('delivered','cancelled')) then
        new.status := old.status;
      end if;
      new.merchant_id := old.merchant_id; new.rider_id := old.rider_id; new.customer_id := old.customer_id;
      new.user_id := old.user_id; new.user_email := old.user_email; new.items := old.items;
      new.payment_mode := old.payment_mode; new.payment_method := old.payment_method; new.payment_status := old.payment_status;
      new.payment_utr := old.payment_utr; new.payment_note := old.payment_note;
      new.payment_verification_status := old.payment_verification_status;
      new.payment_verified_at := old.payment_verified_at; new.payment_verified_by := old.payment_verified_by;
      new.total_bill := old.total_bill; new.total_amount := old.total_amount; new.total := old.total; new.final_amount := old.final_amount;
      new.delivery_fee := old.delivery_fee; new.delivery_charge := old.delivery_charge; new.tax := old.tax; new.discount := old.discount;
      new.shipping_fee := old.shipping_fee; new.platform_fee := old.platform_fee; new.processing_fee := old.processing_fee; new.cod_fee := old.cod_fee;
      new.coupon_code := old.coupon_code; new.delivery_speed := old.delivery_speed; new.delivery_speed_fee := old.delivery_speed_fee;
      new.delivery_partner := old.delivery_partner; new.courier_name := old.courier_name; new.courier_tracking := old.courier_tracking;
      new.delivery_secure_code := old.delivery_secure_code; new.customer_otp := old.customer_otp; new.delivered_at := old.delivered_at;
      new.rx_verified := old.rx_verified; new.prescription_verified := old.prescription_verified;
      new.rider_lat := old.rider_lat; new.rider_lon := old.rider_lon; new.rider_pickup_stage := old.rider_pickup_stage; new.pickup_deadline_at := old.pickup_deadline_at;
      new.razorpay_payment_id := old.razorpay_payment_id;
    end if;
  end if;
  return new;
end
$function$;

drop policy if exists orders_sel on public.orders;
create policy orders_sel on public.orders
for select
using (
  is_admin()
  or user_email = (select auth.email())
  or (
    merchant_id in (
      select m.id from public.merchants m
      where m.auth_user_id = (select auth.uid())
         or m.email = (select auth.email())
    )
    and (
      lower(coalesce(nullif(payment_mode, ''), payment_method, '')) ~ '(cod|cash)'
      or payment_verification_status = 'verified'
      or (
        payment_verification_status is null
        and (
          lower(coalesce(nullif(payment_mode, ''), payment_method, '')) ~ '(cod|cash)'
          or lower(coalesce(payment_status, '')) ~ '(paid|success|captured|verified|complete)'
        )
      )
    )
  )
  or rider_id in (
    select r.id from public.riders r
    where r.auth_user_id = (select auth.uid())
       or r.email = (select auth.email())
  )
);
