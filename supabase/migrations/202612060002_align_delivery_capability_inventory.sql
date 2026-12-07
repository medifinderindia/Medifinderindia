-- Match checkout delivery stock verification with the same active/approved
-- product statuses accepted by the authoritative order finalizers.
create or replace function public.get_customer_delivery_capability(p_pincode text, p_product_ids bigint[])
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'auth'
as $function$
declare
  v_zone public.service_zones%rowtype;
  v_riders integer := 0;
  v_same boolean := false;
  v_express boolean := false;
  v_stock_ok boolean := false;
  v_ids bigint[];
begin
  if auth.uid() is null then
    raise exception 'Authentication required';
  end if;

  v_ids := coalesce(p_product_ids, '{}'::bigint[]);
  select * into v_zone
  from public.service_zones
  where (pincode = p_pincode or pin = p_pincode)
    and status = 'approved'
    and coalesce(is_active, true)
  order by created_at desc nulls last
  limit 1;

  if not found then
    return jsonb_build_object(
      'serviceable', false, 'sameday', false, 'express_30m', false,
      'stock_verified', false, 'reason', 'PIN code is not in an active approved service zone'
    );
  end if;

  if cardinality(v_ids) = 0 then
    v_stock_ok := false;
  else
    select count(*) = cardinality(v_ids)
       and coalesce(bool_and(coalesce(m.stock_qty, 0) > 0), false)
      into v_stock_ok
    from unnest(v_ids) x(id)
    join public.medicines m on m.id = x.id
    where lower(coalesce(m.status, '')) in ('approved', 'active')
      and coalesce(m.is_visible, true) = true;
  end if;

  select count(*) into v_riders
  from public.riders
  where is_verified = true
    and lower(coalesce(status, '')) in ('online', 'active')
    and lower(coalesce(duty_status, '')) in ('online', 'active', 'on_duty')
    and coalesce(has_active_order, false) = false
    and coalesce(is_on_route, false) = false
    and coalesce(last_active_at, updated_at) > now() - interval '3 minutes';

  select coalesce(v_zone.svc_sameday, false)
      and v_stock_ok
      and exists (
        select 1 from public.delivery_partner_capacity c
        where c.service_zone_id = v_zone.id
          and c.service_level = 'sameday'
          and c.is_active and c.is_verified
          and c.verified_at > now() - interval '24 hours'
          and c.active_partners > 0
          and c.current_orders < c.max_concurrent_orders
      )
      and v_riders > 0
    into v_same;

  select coalesce(v_zone.svc_30min, false)
      and v_stock_ok
      and exists (
        select 1 from public.delivery_partner_capacity c
        where c.service_zone_id = v_zone.id
          and c.service_level = 'express_30m'
          and c.is_active and c.is_verified
          and c.verified_at > now() - interval '15 minutes'
          and c.active_partners > 0
          and c.current_orders < c.max_concurrent_orders
      )
      and v_riders > 0
    into v_express;

  return jsonb_build_object(
    'serviceable', true,
    'sameday', v_same,
    'express_30m', v_express,
    'stock_verified', v_stock_ok,
    'fresh_online_riders', v_riders,
    'reason', case
      when not v_stock_ok then 'Current cart stock is not fully verified'
      when v_riders = 0 then 'No fresh verified delivery rider is online'
      else 'Availability depends on current verified partner capacity'
    end
  );
end
$function$;
