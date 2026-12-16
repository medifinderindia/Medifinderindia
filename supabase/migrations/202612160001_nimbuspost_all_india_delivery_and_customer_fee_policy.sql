CREATE OR REPLACE FUNCTION public.get_customer_delivery_capability(p_pincode text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'auth'
AS $function$
declare v_zone public.service_zones%rowtype; v_riders integer:=0; v_same boolean:=false; v_express boolean:=false;
begin
 if auth.uid() is null then raise exception 'Authentication required'; end if;
 select * into v_zone from public.service_zones
  where (pincode=p_pincode or pin=p_pincode) and status='approved' and coalesce(is_active,true) limit 1;
 if not found then
   -- National standard shipping is validated by the live NimbusPost quote at checkout.
   -- Local rider delivery remains unavailable outside an approved MediFinder zone.
   return jsonb_build_object('serviceable',true,'standard_delivery',true,
     'sameday',false,'express_30m',false,
     'reason','Standard delivery is subject to live NimbusPost PIN-code serviceability.');
 end if;
 select count(*) into v_riders from public.riders
  where is_verified=true and lower(coalesce(status,'')) in ('online','active')
    and lower(coalesce(duty_status,'')) in ('online','active','on_duty')
    and coalesce(has_active_order,false)=false and coalesce(is_on_route,false)=false
    and coalesce(last_active_at,updated_at) > now()-interval '3 minutes';
 select exists(select 1 from public.delivery_partner_capacity c where c.service_zone_id=v_zone.id
   and c.service_level='sameday' and c.is_active and c.is_verified
   and c.verified_at > now()-interval '24 hours'
   and c.active_partners>0 and c.current_orders<c.max_concurrent_orders) and v_riders>0 into v_same;
 select exists(select 1 from public.delivery_partner_capacity c where c.service_zone_id=v_zone.id
   and c.service_level='express_30m' and c.is_active and c.is_verified
   and c.verified_at > now()-interval '15 minutes'
   and c.active_partners>0 and c.current_orders<c.max_concurrent_orders) and v_riders>0 into v_express;
 return jsonb_build_object('serviceable',true,'sameday',v_same,'express_30m',v_express,
   'fresh_online_riders',v_riders,'reason',case when v_riders=0 then 'No fresh verified delivery rider is online' else 'Availability depends on current verified partner capacity' end);
end $function$;

CREATE OR REPLACE FUNCTION public.consume_nimbuspost_checkout_quote(p_quote_id uuid, p_user_id uuid, p_pin text, p_items jsonb, p_subtotal numeric, p_order_id text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_quote public.nimbuspost_checkout_quotes%rowtype;
  v_input_lines jsonb;
  v_saved_lines jsonb;
  v_subtotal numeric(12,2);
  v_weight numeric(10,3);
  v_min_merchant bigint;
  v_max_merchant bigint;
  v_count integer;
begin
  if p_quote_id is null or p_user_id is null or p_order_id is null or btrim(p_order_id) = '' then
    raise exception 'A valid NimbusPost quote and order identity are required.';
  end if;
  if p_pin !~ '^[1-9][0-9]{5}$' or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'NimbusPost quote PIN or cart is invalid.';
  end if;

  select * into v_quote
  from public.nimbuspost_checkout_quotes
  where id = p_quote_id
  for update;

  if not found then raise exception 'NimbusPost delivery quote was not found. Please refresh checkout.'; end if;
  if v_quote.status = 'consumed' and v_quote.order_id = p_order_id and v_quote.user_id = p_user_id then
    return jsonb_build_object('quote_id',v_quote.id,'quote_amount',case when v_quote.quote_amount>=100 then 60 else greatest(0,v_quote.quote_amount-30) end,
      'courier_cost',v_quote.quote_amount,'merchant_id',v_quote.merchant_id,'warehouse_id',v_quote.warehouse_id,
      'subtotal',v_quote.subtotal,'weight_kg',v_quote.weight_kg,'courier_name',v_quote.courier_name);
  end if;
  if v_quote.status <> 'issued' or v_quote.expires_at <= now() then
    raise exception 'NimbusPost quote expired or already used. Please refresh checkout.';
  end if;
  if v_quote.user_id <> p_user_id or v_quote.destination_pincode <> p_pin then
    raise exception 'NimbusPost quote does not belong to this customer or delivery PIN.';
  end if;

  select
    jsonb_agg(jsonb_build_object('medicine_id',s.medicine_id,'quantity',s.quantity) order by s.medicine_id),
    round(sum(coalesce(nullif(m.selling_price,0),nullif(m.unit_price,0),m.mrp,0) * s.quantity),2),
    round(sum((case when m.weight_kg is not null and m.weight_kg > 0 then m.weight_kg else 0.2 end) * s.quantity),3),
    min(m.merchant_id), max(m.merchant_id), count(*)
  into v_input_lines,v_subtotal,v_weight,v_min_merchant,v_max_merchant,v_count
  from (
    select (coalesce(x->>'medicine_id',x->>'id'))::bigint as medicine_id,
           sum((coalesce(x->>'quantity',x->>'qty'))::integer)::integer as quantity
    from jsonb_array_elements(p_items) x
    group by (coalesce(x->>'medicine_id',x->>'id'))::bigint
  ) s
  join public.medicines m on m.id = s.medicine_id;

  if v_input_lines is null or v_count = 0 then raise exception 'NimbusPost cart products could not be verified.'; end if;
  if exists (
    select 1 from (
      select (coalesce(x->>'medicine_id',x->>'id'))::bigint as medicine_id,
             sum((coalesce(x->>'quantity',x->>'qty'))::integer)::integer as quantity
      from jsonb_array_elements(p_items) x
      group by (coalesce(x->>'medicine_id',x->>'id'))::bigint
    ) s join public.medicines m on m.id=s.medicine_id
    where s.quantity <= 0
      or lower(coalesce(m.status,'')) not in ('active','approved')
  ) then raise exception 'A NimbusPost cart item is unavailable or out of stock.'; end if;

  select coalesce(jsonb_agg(jsonb_build_object('medicine_id',x.medicine_id,'quantity',x.quantity) order by x.medicine_id),'[]'::jsonb)
  into v_saved_lines
  from jsonb_to_recordset(v_quote.product_lines) as x(medicine_id bigint, quantity integer);

  if v_saved_lines <> v_input_lines then raise exception 'NimbusPost quote cart no longer matches the checkout cart.'; end if;
  if v_min_merchant is null or v_min_merchant <> v_max_merchant or v_min_merchant <> v_quote.merchant_id then
    raise exception 'NimbusPost quote pharmacy does not match the checkout cart.';
  end if;
  if abs(coalesce(v_subtotal,0) - v_quote.subtotal) >= 0.01
     or abs(coalesce(p_subtotal,0) - v_quote.subtotal) >= 0.01 then
    raise exception 'NimbusPost quote subtotal changed. Please refresh checkout.';
  end if;
  if abs(coalesce(v_weight,0) - v_quote.weight_kg) > 0.001 then
    raise exception 'NimbusPost parcel weight changed. Please refresh checkout.';
  end if;

  select count(*) into v_count
  from public.merchant_warehouses w
  where w.id = v_quote.warehouse_id
    and w.merchant_id = v_quote.merchant_id
    and lower(coalesce(w.status,'')) = 'verified';
  if v_count <> 1 then raise exception 'The quoted merchant warehouse is no longer Admin-verified.'; end if;

  update public.nimbuspost_checkout_quotes
  set status='consumed', consumed_at=now(), order_id=p_order_id
  where id=p_quote_id and status='issued';
  if not found then raise exception 'NimbusPost quote was already consumed. Please refresh checkout.'; end if;

  return jsonb_build_object('quote_id',v_quote.id,'quote_amount',case when v_quote.quote_amount>=100 then 60 else greatest(0,v_quote.quote_amount-30) end,
    'courier_cost',v_quote.quote_amount,'merchant_id',v_quote.merchant_id,'warehouse_id',v_quote.warehouse_id,
    'subtotal',v_quote.subtotal,'weight_kg',v_quote.weight_kg,'courier_name',v_quote.courier_name);
end;
$function$;

CREATE OR REPLACE FUNCTION public.create_customer_cod_order_v2(p_checkout jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_uid uuid := auth.uid();
  v_items jsonb := p_checkout->'items';
  v_customer jsonb := p_checkout->'customer';
  v_address jsonb := p_checkout->'address';
  v_request_id uuid := nullif(p_checkout->>'request_id','')::uuid;
  v_patient_id text := nullif(btrim(p_checkout->>'patient_id'),'');
  v_patient_name text := null;
  v_prescription_path text := nullif(p_checkout->>'prescription_path','');
  v_speed text := coalesce(nullif(p_checkout->>'delivery_speed',''),'manual');
  v_speed_fee numeric(12,2) := coalesce((p_checkout->>'speed_fee')::numeric,0);
  v_coupon_id uuid := nullif(p_checkout->>'coupon_id','')::uuid;
  v_coupon_code text := upper(nullif(btrim(p_checkout->>'coupon_code'),''));
  v_coupon_source text := nullif(p_checkout->>'coupon_source','');
  v_coupon_discount numeric(12,2) := coalesce((p_checkout->>'coupon_discount')::numeric,0);
  v_coins integer := coalesce((p_checkout->>'coins_to_spend')::integer,0);
  v_coupon public.coupons%rowtype;
  v_personal public.user_coupons%rowtype;
  v_coupon_expected numeric(12,2) := 0;
  v_coupon_value numeric(12,2) := 0;
  v_coupon_max numeric(12,2);
  v_min_order numeric(12,2) := 0;
  v_coupon_kind text;
  v_coin_balance integer := 0;
  v_capability jsonb;
  v_ids bigint[];
  v_result jsonb;
  v_subtotal numeric(12,2);
  v_delivery numeric(12,2);
  v_shipping numeric(12,2);
  v_platform numeric(12,2);
  v_processing numeric(12,2);
  v_cod_fee numeric(12,2) := 11;
  v_total numeric(12,2);
  v_order_id text;
  v_quote_id uuid := nullif(p_checkout->>'nimbuspost_quote_id','')::uuid;
  v_quote jsonb;
  v_phone text;
  v_name text;
  v_house text;
  v_area text;
  v_landmark text;
  v_city text;
  v_state text;
  v_pin text;
  v_lat numeric;
  v_lon numeric;
begin
  if v_uid is null then raise exception 'Please sign in before placing a COD order.' using errcode = '28000'; end if;
  if p_checkout is null or jsonb_typeof(v_items) <> 'array' or jsonb_array_length(v_items) < 1 then
    raise exception 'Your cart is empty.' using errcode = '22023';
  end if;

  v_name := btrim(coalesce(v_customer->>'name',''));
  v_phone := regexp_replace(coalesce(v_customer->>'phone',''), '\D', '', 'g');
  v_house := btrim(coalesce(v_address->>'house',''));
  v_area := btrim(coalesce(v_address->>'area',''));
  v_landmark := btrim(coalesce(v_address->>'landmark',''));
  v_city := btrim(coalesce(v_address->>'city',''));
  v_state := btrim(coalesce(v_address->>'state',''));
  v_pin := btrim(coalesce(v_address->>'pincode',''));
  v_lat := nullif(p_checkout->>'user_lat','')::numeric;
  v_lon := nullif(p_checkout->>'user_lon','')::numeric;

  if v_name='' or v_phone !~ '^[6-9][0-9]{9}$' or length(v_house)<4 or length(v_city)<2 or v_pin !~ '^[1-9][0-9]{5}$' then
    raise exception 'Enter a valid recipient, Indian mobile number and complete delivery address.' using errcode = '22023';
  end if;
  if v_request_id is null then raise exception 'Checkout request ID is missing. Please restart checkout.' using errcode = '22023'; end if;
  if v_speed not in ('manual','sameday','express') then raise exception 'Invalid delivery speed.' using errcode = '22023'; end if;
  if (v_speed='manual' and v_speed_fee<>0) or (v_speed='sameday' and v_speed_fee<>10) or (v_speed='express' and v_speed_fee<>20) then
    raise exception 'Delivery speed fee does not match the configured checkout fee.' using errcode = '22023';
  end if;

  select array_agg(distinct (x->>'medicine_id')::bigint order by (x->>'medicine_id')::bigint)
    into v_ids
  from jsonb_array_elements(v_items) x
  where coalesce(x->>'medicine_id','') ~ '^[0-9]+$';
  if coalesce(cardinality(v_ids),0)=0 then raise exception 'Cart contains an invalid product ID.' using errcode = '22023'; end if;

  v_capability := public.get_customer_delivery_capability(v_pin,v_ids);
  if coalesce((v_capability->>'serviceable')::boolean,false) is not true
     or coalesce((v_capability->>'stock_verified')::boolean,false) is not true then
    raise exception 'Delivery zone or cart stock could not be verified. Please refresh and try again.' using errcode = 'P0001';
  end if;

  -- Enforce the ₹70 medicine subtotal minimum before creating any COD order.
  select coalesce(sum((case when coalesce(m.selling_price,0)>0 then m.selling_price
    when coalesce(m.unit_price,0)>0 then m.unit_price else coalesce(m.mrp,0) end)
    *(x->>'quantity')::integer),0)
  into v_subtotal
  from jsonb_array_elements(v_items) x
  join public.medicines m on m.id=(x->>'medicine_id')::bigint;
  if v_subtotal<70 then
    raise exception using message = 'Minimum medicine order is ₹70. Add ₹'||to_char(70-v_subtotal,'FM999999990.00')||' more to continue.',
      errcode = 'P0001';
  end if;
  if v_speed='express' and coalesce((v_capability->>'express_30m')::boolean,false) is not true then
    raise exception '30-minute delivery is not currently available for this PIN code.' using errcode = 'P0001';
  end if;
  if v_speed='sameday' and coalesce((v_capability->>'sameday')::boolean,false) is not true then
    raise exception 'Same Day delivery is not currently available for this PIN code.' using errcode = 'P0001';
  end if;

  if v_patient_id is not null then
    select p.name into v_patient_name from public.patients p
    where p.id=v_patient_id and p.user_id=v_uid::text limit 1;
    if not found then raise exception 'Selected patient does not belong to this account. Please select again.' using errcode = '42501'; end if;
  end if;

  if v_coins<0 or v_coupon_discount<0 then raise exception 'Invalid discount or Tablet Coin amount.' using errcode = '22023'; end if;

  if v_coupon_code is not null then
    if v_coupon_id is null or v_coupon_source not in ('public','personal') then raise exception 'Coupon details are incomplete.' using errcode = '22023'; end if;
    if v_coupon_source='personal' then
      select * into v_personal from public.user_coupons
      where id=v_coupon_id and user_id=v_uid and upper(code)=v_coupon_code and coalesce(is_used,false)=false for update;
      if not found then raise exception 'Personal coupon is unavailable or already used.' using errcode = 'P0001'; end if;
      select * into v_coupon from public.coupons
      where upper(code)=v_coupon_code and is_active=true order by created_at desc nulls last limit 1 for update;
    else
      select * into v_coupon from public.coupons
      where id=v_coupon_id and upper(code)=v_coupon_code and is_active=true for update;
    end if;
    if v_coupon.id is null then raise exception 'Coupon is no longer active or has no configured discount.' using errcode = 'P0001'; end if;
    if v_coupon.start_date is not null and v_coupon.start_date>now() then raise exception 'Coupon is not active yet.' using errcode = 'P0001'; end if;
    if coalesce(v_coupon.end_date,v_coupon.expiry) is not null and coalesce(v_coupon.end_date,v_coupon.expiry)<now() then raise exception 'Coupon has expired.' using errcode = 'P0001'; end if;
    if coalesce(v_coupon.max_uses,v_coupon.usage_limit,0)>0 and coalesce(v_coupon.used_count,0)>=coalesce(v_coupon.max_uses,v_coupon.usage_limit) then
      raise exception 'Coupon usage limit reached.' using errcode = 'P0001';
    end if;
    v_min_order:=coalesce(v_coupon.min_order_amount,v_coupon.min_order,0);
    v_coupon_kind:=lower(coalesce(v_coupon.discount_type,'fixed'));
    v_coupon_value:=coalesce(v_coupon.discount_value,v_coupon.discount,0);
    v_coupon_max:=coalesce(v_coupon.max_discount_amount,v_coupon.max_discount);
    if v_coupon_value<=0 then raise exception 'Coupon discount is not configured.' using errcode = 'P0001'; end if;

    select coalesce(sum((case when coalesce(m.selling_price,0)>0 then m.selling_price
      when coalesce(m.unit_price,0)>0 then m.unit_price else coalesce(m.mrp,0) end)*(x->>'quantity')::integer),0)
    into v_subtotal from jsonb_array_elements(v_items) x
    join public.medicines m on m.id=(x->>'medicine_id')::bigint;
    if v_subtotal<v_min_order then raise exception 'Coupon minimum order not met.' using errcode = 'P0001'; end if;
    if v_coupon_kind in ('percentage','percent') then
      v_coupon_expected:=least(v_subtotal*v_coupon_value/100,coalesce(nullif(v_coupon_max,0),v_subtotal),v_subtotal);
    else
      v_coupon_expected:=least(v_coupon_value,v_subtotal);
    end if;
    v_coupon_expected:=round(v_coupon_expected,2);
    if abs(v_coupon_expected-v_coupon_discount)>=0.01 then raise exception 'Coupon discount amount changed. Reapply the coupon.' using errcode = 'P0001'; end if;
  elsif v_coupon_discount<>0 or v_coupon_id is not null then
    raise exception 'Coupon reference missing.' using errcode = '22023';
  end if;

  if v_coins>0 then
    select coalesce(coins,0) into v_coin_balance from public.profiles where id=v_uid::text for update;
    if not found or v_coin_balance<v_coins then raise exception 'Your Tablet Coin balance has changed. Refresh and try again.' using errcode = 'P0001'; end if;
  end if;

  v_result:=public.create_customer_cod_order(v_items,v_name,v_phone,v_house,v_area,v_landmark,v_city,v_state,v_pin,
    v_patient_name,v_prescription_path,v_request_id,v_lat,v_lon);
  if coalesce((v_result->>'success')::boolean,false) is not true then raise exception 'COD order could not be created.' using errcode = 'P0001'; end if;
  if coalesce((v_result->>'already_processed')::boolean,false) is true then return v_result; end if;

  v_order_id:=v_result->>'order_id';
  v_subtotal:=coalesce((v_result->>'subtotal')::numeric,0);
  v_delivery:=coalesce((v_result->>'delivery_fee')::numeric,0);
  if v_speed='manual' then
    if v_quote_id is null then raise exception 'A live NimbusPost quote is required for standard delivery.'; end if;
    v_quote:=public.consume_nimbuspost_checkout_quote(v_quote_id,v_uid,v_pin,v_items,v_subtotal,v_order_id);
    v_delivery:=(v_quote->>'quote_amount')::numeric;
  elsif v_quote_id is not null then raise exception 'Fast delivery must not use a NimbusPost standard-delivery quote.'; end if; v_shipping:=coalesce((v_result->>'shipping_fee')::numeric,0); v_platform:=coalesce((v_result->>'platform_fee')::numeric,0); v_processing:=coalesce((v_result->>'processing_fee')::numeric,0);
  if v_subtotal<70 then raise exception 'Minimum medicine order is ₹70. Add more items to continue.' using errcode = 'P0001'; end if;
  if v_coins>floor(v_subtotal-v_coupon_discount) then raise exception 'Tablet Coin discount exceeds the remaining medicine value.' using errcode = 'P0001'; end if;

  v_total:=round(v_subtotal+v_delivery+v_shipping+v_platform+v_processing+v_cod_fee+v_speed_fee-v_coupon_discount-v_coins,2);
  if v_total<1 then raise exception 'Final payable amount must be at least ₹1.' using errcode = 'P0001'; end if;

  update public.orders set patient_id=v_patient_id,patient_name=v_patient_name,delivery_speed=v_speed,
    delivery_speed_fee=v_speed_fee,shipping_fee=v_shipping,platform_fee=v_platform,processing_fee=v_processing,cod_fee=v_cod_fee,
    discount=round(v_coupon_discount+v_coins,2),coupon_code=v_coupon_code,delivery_fee=v_delivery,
    delivery_charge=v_delivery,courier_cost=coalesce((v_quote->>'courier_cost')::numeric,0),nimbuspost_quote_id=v_quote_id,merchant_warehouse_id=(v_quote->>'warehouse_id')::uuid,total=v_subtotal,total_amount=v_total,final_amount=v_total,
    total_bill='₹'||to_char(v_total,'FM999999990.00')
  where order_id=v_order_id and user_id=v_uid::text;
  if not found then raise exception 'Created COD order could not be updated with the verified checkout bill.' using errcode = 'P0001'; end if;

  if v_coins>0 then
    update public.profiles set coins=coalesce(coins,0)-v_coins,updated_at=now()
    where id=v_uid::text and coalesce(coins,0)>=v_coins;
    if not found then raise exception 'Tablet Coin deduction failed.' using errcode = 'P0001'; end if;
    insert into public.coin_transactions(user_id,type,amount,reason,ref_id)
    values(v_uid,'redeem',v_coins,'Used on COD order',v_order_id);
  end if;

  if v_coupon_code is not null then
    update public.coupons set used_count=coalesce(used_count,0)+1
    where id=v_coupon.id and is_active=true
      and (max_uses is null or coalesce(used_count,0)<max_uses)
      and (usage_limit is null or coalesce(used_count,0)<usage_limit);
    if not found then raise exception 'Coupon usage could not be recorded.' using errcode = 'P0001'; end if;
    if v_coupon_source='personal' then
      update public.user_coupons set is_used=true
      where id=v_coupon_id and user_id=v_uid and coalesce(is_used,false)=false;
      if not found then raise exception 'Personal coupon could not be marked as used.' using errcode = 'P0001'; end if;
    end if;
  end if;

  return jsonb_build_object('success',true,'already_processed',false,'order_id',v_order_id,'status','pending',
    'payment_method','COD','subtotal',v_subtotal,'delivery_fee',v_delivery,'shipping_fee',v_shipping,'platform_fee',v_platform,
    'processing_fee',v_processing,'cod_fee',v_cod_fee,'delivery_speed',v_speed,'delivery_speed_fee',v_speed_fee,
    'coupon_discount',v_coupon_discount,'coins_used',v_coins,'total_amount',v_total,
    'patient_id',v_patient_id,'patient_name',v_patient_name);
end;
$function$;

CREATE OR REPLACE FUNCTION public.finalize_gateway_draft(p_draft_id text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
 d public.gateway_payment_drafts%rowtype; p jsonb; c jsonb; lines jsonb; v_items jsonb; v_text text; v_name text; v_phone text; v_addr text;
 v_sub numeric; v_fees jsonb; v_delivery numeric; v_shipping numeric; v_platform numeric; v_processing numeric; v_online_discount numeric; v_total numeric; v_current_sub numeric;
 v_order_row public.orders%rowtype; v_merchant bigint; v_maxmerchant bigint;
 v_pin text; v_capability jsonb; v_ids bigint[]; v_expected_delivery numeric;
 v_patient_id text; v_patient_name text; v_quote_id uuid; v_quote jsonb; v_coupon public.coupons%rowtype; v_coupon_id uuid; v_coupon_code text; v_coupon_discount numeric:=0; v_coupon_expected numeric:=0; v_coupon_value numeric:=0; v_coupon_max numeric; v_coupon_min numeric:=0; v_coupon_kind text; v_coin integer:=0; v_profile_coins integer:=0; v_rows integer:=0; v_speed numeric:=0;
begin
 select * into d from public.gateway_payment_drafts where id=p_draft_id for update;
 if not found then raise exception 'Draft not found'; end if;
 if d.status='finalized' then return jsonb_build_object('status','finalized','order_id',d.order_id); end if;
 if d.status<>'verified' then raise exception 'Draft payment is not verified'; end if;
 if coalesce(d.utr,'') !~ '^[0-9]{10,16}$' then raise exception 'Verified UTR missing or invalid'; end if;
 if exists(select 1 from public.orders where order_id=d.order_id) then raise exception 'Order ID already exists'; end if;
 p:=d.checkout_payload; c:=p->'customer'; lines:=p->'items'; v_fees:=p->'fees'; v_quote_id:=nullif(p->>'nimbuspost_quote_id','')::uuid;
 if coalesce(p->>'payment_method','ONLINE')<>'ONLINE' then raise exception 'Invalid gateway payment method'; end if;
 v_name:=trim(coalesce(c->>'name','')); v_phone:=coalesce(c->>'phone',''); v_addr:=trim(coalesce(c->>'address','')); v_pin:=trim(coalesce(c->>'pincode',''));
 if v_name='' or length(v_phone)<>10 or v_phone ~ '[^0-9]' or length(v_addr)<8 or length(v_pin)<>6 or v_pin ~ '[^0-9]' or left(v_pin,1)='0' or jsonb_typeof(lines)<>'array' or jsonb_array_length(lines)=0 then raise exception 'Draft customer/cart data invalid'; end if;
 v_sub:=coalesce((p->>'subtotal')::numeric,0);
 if v_sub<70 then raise exception 'Minimum medicine order is ₹70. Add more items to continue.' using errcode='P0001'; end if;
 v_delivery:=coalesce((v_fees->>'delivery')::numeric,0); v_shipping:=coalesce((v_fees->>'shipping')::numeric,0);
 v_platform:=coalesce((v_fees->>'platform')::numeric,0); v_processing:=coalesce((v_fees->>'processing')::numeric,0); v_speed:=coalesce((v_fees->>'speed')::numeric,0);
 v_online_discount:=coalesce((v_fees->>'online_discount')::numeric,0);
 v_coupon_discount:=coalesce((v_fees->>'coupon_discount')::numeric,0);
 v_coin:=coalesce((p->>'coins_to_spend')::integer,0);
 if v_coupon_discount<0 or v_coin<0 then raise exception 'Invalid coupon or Tablet Coin discount'; end if;
 if p->'coupon' is not null and p->'coupon'<>'null'::jsonb then
   v_coupon_id:=nullif(p->'coupon'->>'id','')::uuid; v_coupon_code:=upper(trim(coalesce(p->'coupon'->>'code','')));
   if v_coupon_id is null or v_coupon_code='' then raise exception 'Coupon identity missing'; end if;
   select * into v_coupon from public.coupons where id=v_coupon_id and upper(code)=v_coupon_code for update;
   if not found or not coalesce(v_coupon.is_active,false) then raise exception 'Coupon is no longer active'; end if;
   if v_coupon.start_date is not null and v_coupon.start_date>now() then raise exception 'Coupon is not active yet'; end if;
   if coalesce(v_coupon.end_date,v_coupon.expiry) is not null and coalesce(v_coupon.end_date,v_coupon.expiry)<now() then raise exception 'Coupon has expired'; end if;
   if coalesce(v_coupon.max_uses,v_coupon.usage_limit,0)>0 and coalesce(v_coupon.used_count,0)>=coalesce(v_coupon.max_uses,v_coupon.usage_limit) then raise exception 'Coupon usage limit reached'; end if;
   v_coupon_min:=coalesce(v_coupon.min_order_amount,v_coupon.min_order,0); if v_sub<v_coupon_min then raise exception 'Coupon minimum order not met'; end if;
   v_coupon_kind:=lower(coalesce(v_coupon.discount_type,'fixed')); v_coupon_value:=coalesce(v_coupon.discount_value,v_coupon.discount,0); v_coupon_max:=coalesce(v_coupon.max_discount_amount,v_coupon.max_discount);
   if v_coupon_value<=0 then raise exception 'Coupon discount is not configured'; end if;
   if v_coupon_kind in ('percentage','percent') then v_coupon_expected:=least(v_sub*v_coupon_value/100,coalesce(nullif(v_coupon_max,0),v_sub),v_sub); else v_coupon_expected:=least(v_coupon_value,v_sub); end if;
   v_coupon_expected:=round(v_coupon_expected,2); if abs(v_coupon_expected-v_coupon_discount)>=0.01 then raise exception 'Coupon discount amount mismatch'; end if;
 elsif v_coupon_discount<>0 then raise exception 'Coupon reference missing'; end if;
 if v_coin>0 then select coalesce(coins,0) into v_profile_coins from public.profiles where id=d.user_id::text for update; if not found or v_profile_coins<v_coin or v_coin>floor(v_sub-v_coupon_discount) then raise exception 'Tablet Coin balance or discount limit changed'; end if; end if;
 if v_delivery<0 or v_shipping<0 or v_platform<0 or v_processing<0 or v_speed<0 or v_online_discount<>0
    or (v_quote_id is null and v_sub<150 and v_delivery not in (5,20,30))
    or (v_quote_id is null and v_sub>=150 and v_sub<499 and v_delivery not in (5,15,30))
    or (v_sub>=499 and v_delivery<>0)
    or (coalesce(p->>'delivery_speed','manual')<>'manual' and v_quote_id is not null)
    or (coalesce(p->>'delivery_speed','manual')='manual' and v_speed<>0)
    or (coalesce(p->>'delivery_speed','manual')='sameday' and v_speed<>10)
    or (coalesce(p->>'delivery_speed','manual')='express' and v_speed<>20)
    or coalesce(p->>'delivery_speed','manual') not in ('manual','sameday','express')
    or (v_sub>=499 and (v_shipping<>0 or v_platform<>0 or v_processing<>0))
    or (v_sub<150 and not ((v_shipping=2 and v_platform=2 and v_processing=1.50) or (v_shipping=5 and v_platform=4 and v_processing=2) or (v_shipping=7 and v_platform=4 and v_processing=2)))
    or (v_sub>=150 and v_sub<499 and not ((v_shipping=2 and v_platform=1 and v_processing=1) or (v_shipping=3 and v_platform=2.50 and v_processing=3) or (v_shipping=4 and v_platform=3 and v_processing=2.50)))
  then raise exception 'Fee policy validation failed'; end if;
 select array_agg(distinct (x->>'id')::bigint) into v_ids from jsonb_array_elements(lines) x;
 if v_ids is null then raise exception 'Cart product IDs are invalid'; end if;
 v_capability:=public.get_customer_delivery_capability(v_pin,v_ids);
 if coalesce((v_capability->>'serviceable')::boolean,false) is not true
    or coalesce((v_capability->>'stock_verified')::boolean,false) is not true then
   raise exception 'Delivery zone or stock could not be verified';
 end if;
 if v_sub>=499 and (v_delivery<>0 or v_shipping<>0 or v_platform<>0 or v_processing<>0) then raise exception 'Free-delivery threshold validation failed'; end if;
 if coalesce(p->>'delivery_speed','manual')='express' and coalesce((v_capability->>'express_30m')::boolean,false) is not true then raise exception 'Express delivery is no longer available'; end if;
 if coalesce(p->>'delivery_speed','manual')='sameday' and coalesce((v_capability->>'sameday')::boolean,false) is not true then raise exception 'Same Day delivery is no longer available'; end if;
 v_patient_id:=nullif(trim(coalesce(p->'patient'->>'id','')),'');
 if v_patient_id is not null then
   select pt.name into v_patient_name from public.patients pt where pt.id=v_patient_id and pt.user_id=d.user_id::text limit 1;
   if not found then raise exception 'Selected patient does not belong to this account'; end if;
 end if;
 select coalesce(sum(coalesce(m.selling_price,m.unit_price,m.mrp)*(x->>'qty')::int),0) into v_current_sub
 from jsonb_array_elements(lines) x join public.medicines m on m.id::text=x->>'id';
 if abs(v_current_sub-v_sub)>=0.01 then raise exception 'Medicine price changed since checkout; payment/order reconciliation required'; end if;
 if v_current_sub<70 then raise exception 'Minimum medicine order is ₹70.' using errcode='P0001'; end if;
 v_total:=v_sub+v_delivery+v_shipping+v_platform+v_processing+v_speed-v_online_discount-v_coupon_discount-v_coin;
 if abs(v_total-coalesce((p->>'total')::numeric,0))>=0.01 then raise exception 'Draft payload total mismatch'; end if;
 if abs(v_total-d.amount)>=0.01 then raise exception 'Draft amount mismatch'; end if;
 if d.gateway_amount is null or abs(d.gateway_amount-v_total)>=0.01 then raise exception 'FamGateway exact amount mismatch'; end if;
 if exists(select 1 from jsonb_array_elements(lines) x where coalesce((x->>'qty')::integer,0)<=0) then raise exception 'Invalid item quantity'; end if;
 if exists(select 1 from jsonb_array_elements(lines) x left join public.medicines m on m.id::text=x->>'id' where m.id is null) then raise exception 'Medicine lookup failed'; end if;
 if exists(select 1 from jsonb_array_elements(lines) x join public.medicines m on m.id::text=x->>'id' where lower(coalesce(m.status,'')) not in ('active','approved') or coalesce(m.stock_qty,0)<(x->>'qty')::int) then raise exception 'Medicine unavailable or insufficient stock'; end if;
 if exists(select 1 from jsonb_array_elements(lines) x join public.medicines m on m.id::text=x->>'id' where upper(coalesce(m.prescription_req,'NO')) in ('YES','TRUE','REQUIRED') or coalesce(m.is_rx,false)) then raise exception 'Prescription medicines require manual review'; end if;
 select min(m.merchant_id),max(m.merchant_id) into v_merchant,v_maxmerchant from jsonb_array_elements(lines) x join public.medicines m on m.id::text=x->>'id';
 if v_merchant is null or v_merchant is distinct from v_maxmerchant then raise exception 'Items belong to different pharmacies; multi-merchant checkout not supported'; end if;
 if coalesce(p->>'delivery_speed','manual')='manual' and v_quote_id is not null then
   v_quote:=public.consume_nimbuspost_checkout_quote(v_quote_id,d.user_id::uuid,v_pin,lines,v_sub,d.order_id);
   if abs(v_delivery-(v_quote->>'quote_amount')::numeric)>=0.01 then raise exception 'NimbusPost quote amount does not match the payment draft.'; end if;
 elsif v_quote_id is null then
   -- Current checkout uses the published distance/subtotal fee table. Shiprocket is
   -- used for fulfilment/rate reference, not as the customer-bill authority.
   -- Still require an Admin-verified merchant warehouse before creating the order.
   select jsonb_build_object('warehouse_id',w.id)
     into v_quote
     from public.merchant_warehouses w
    where w.merchant_id=v_merchant and lower(coalesce(w.status,''))='verified'
    order by w.reviewed_at desc nulls last,w.created_at desc
    limit 1;
   if v_quote is null then raise exception 'Merchant warehouse is not Admin-verified; order cannot be dispatched.'; end if;
 elsif coalesce(p->>'delivery_speed','manual')<>'manual' then
   raise exception 'Fast delivery must not use a NimbusPost standard-delivery quote.';
 end if;
 select string_agg(m.product_name||' × '||(x->>'qty'),', '),
 jsonb_agg(jsonb_build_object(
   'id',m.id,'medicine_id',m.id,'merchant_id',m.merchant_id,
   'product_name',m.product_name,'quantity',(x->>'qty')::int,'qty',(x->>'qty')::int,
   'unit_price',coalesce(m.selling_price,m.unit_price,m.mrp),
   'total_price',coalesce(m.selling_price,m.unit_price,m.mrp)*(x->>'qty')::int,
   'image_url',coalesce(nullif(btrim(m.image_url),''),nullif(btrim(m.image_url_2),''),nullif(btrim(m.image_url_3),''),nullif(btrim(m.image_url_4),'')),
   'product_image',coalesce(nullif(btrim(m.image_url),''),nullif(btrim(m.image_url_2),''),nullif(btrim(m.image_url_3),''),nullif(btrim(m.image_url_4),''))
 ))
 into v_text,v_items from jsonb_array_elements(lines) x join public.medicines m on m.id::text=x->>'id';
 insert into public.orders(order_id,user_id,merchant_id,customer_name,customer_phone,customer_address,address,delivery_address,items_text,items,total,total_amount,final_amount,total_bill,payment_mode,payment_method,payment_status,payment_verification_status,payment_utr,payment_verified_at,status,shipping_fee,delivery_fee,delivery_charge,platform_fee,processing_fee,delivery_speed,delivery_speed_fee,discount,items_img,date_string,patient_id,patient_name,nimbuspost_quote_id,merchant_warehouse_id)
 values(d.order_id,d.user_id::text,v_merchant,v_name,v_phone,v_addr,v_addr,v_addr,v_text,v_items,v_total,v_total,v_total,v_total::text,'UPI','UPI','Paid','verified',d.utr,d.verified_at,'pending',v_shipping,v_delivery,v_delivery,v_platform,v_processing,coalesce(p->>'delivery_speed','manual'),v_speed,(v_online_discount+v_coupon_discount+v_coin),coalesce((select nullif(btrim(x->>'image_url'),'') from jsonb_array_elements(v_items) x where nullif(btrim(x->>'image_url'),'') is not null limit 1),''),to_char(now(),'DD Month YYYY'),v_patient_id,v_patient_name,v_quote_id,(v_quote->>'warehouse_id')::uuid) returning * into v_order_row;
 if v_quote_id is not null then update public.orders set courier_cost=coalesce((v_quote->>'courier_cost')::numeric,0) where order_id=d.order_id; end if;
 insert into public.order_items(order_id,medicine_id,merchant_id,product_name,product_image,image_url,quantity,unit_price,total_price,status)
 select d.order_id,m.id,m.merchant_id,m.product_name,
        coalesce(nullif(btrim(m.image_url),''),nullif(btrim(m.image_url_2),''),nullif(btrim(m.image_url_3),''),nullif(btrim(m.image_url_4),'')),
        coalesce(nullif(btrim(m.image_url),''),nullif(btrim(m.image_url_2),''),nullif(btrim(m.image_url_3),''),nullif(btrim(m.image_url_4),'')),
        (x->>'qty')::int,coalesce(m.selling_price,m.unit_price,m.mrp),coalesce(m.selling_price,m.unit_price,m.mrp)*(x->>'qty')::int,'active'
 from jsonb_array_elements(lines) x join public.medicines m on m.id::text=x->>'id';
 update public.medicines m set stock_qty=m.stock_qty-(x->>'qty')::int from jsonb_array_elements(lines) x where m.id::text=x->>'id' and m.stock_qty >= (x->>'qty')::int;
 get diagnostics v_rows=row_count; if v_rows<>jsonb_array_length(lines) then raise exception 'Stock changed during payment finalization'; end if;
 if v_coin>0 then
   update public.profiles set coins=coalesce(coins,0)-v_coin,updated_at=now() where id=d.user_id::text and coalesce(coins,0)>=v_coin;
   get diagnostics v_rows=row_count; if v_rows<>1 then raise exception 'Tablet Coin deduction failed'; end if;
   insert into public.coin_transactions(user_id,type,amount,reason,ref_id) values(d.user_id,'redeem',v_coin,'Used on order',d.order_id);
 end if;
 if v_coupon_id is not null then
   update public.coupons set used_count=coalesce(used_count,0)+1 where id=v_coupon_id and is_active=true and (max_uses is null or coalesce(used_count,0)<max_uses) and (usage_limit is null or coalesce(used_count,0)<usage_limit);
   get diagnostics v_rows=row_count; if v_rows<>1 then raise exception 'Coupon usage could not be recorded'; end if;
 end if;
 update public.gateway_payment_drafts set status='finalized' where id=p_draft_id;
 return jsonb_build_object('status','finalized','order_id',d.order_id,'amount',v_total,'subtotal',v_sub,'fees',v_fees,'merchant_id',v_merchant);
end $function$;