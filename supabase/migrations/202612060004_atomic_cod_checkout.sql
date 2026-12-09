-- Atomic COD checkout wrapper: delegates inventory locking, order/item creation,
-- stock decrement and seller notifications to the existing COD RPC, then applies
-- patient, configured service-zone fee, coupon and coin accounting in one transaction.
create or replace function public.create_customer_cod_order_v2(p_checkout jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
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
  v_cod_fee numeric(12,2) := 10;
  v_total numeric(12,2);
  v_order_id text;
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
  v_delivery:=greatest(10,coalesce((v_result->>'delivery_fee')::numeric,0));
  if v_subtotal<=0 then raise exception 'Order subtotal is invalid.' using errcode = 'P0001'; end if;
  if v_coins>floor(v_subtotal-v_coupon_discount) then raise exception 'Tablet Coin discount exceeds the remaining medicine value.' using errcode = 'P0001'; end if;

  v_total:=round(v_subtotal+v_delivery+v_cod_fee+v_speed_fee-v_coupon_discount-v_coins,2);
  if v_total<1 then raise exception 'Final payable amount must be at least ₹1.' using errcode = 'P0001'; end if;

  update public.orders set patient_id=v_patient_id,patient_name=v_patient_name,delivery_speed=v_speed,
    delivery_speed_fee=v_speed_fee,shipping_fee=0,platform_fee=0,processing_fee=0,cod_fee=v_cod_fee,
    discount=round(v_coupon_discount+v_coins,2),coupon_code=v_coupon_code,delivery_fee=v_delivery,
    delivery_charge=v_delivery,total=v_subtotal,total_amount=v_total,final_amount=v_total,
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
    'payment_method','COD','subtotal',v_subtotal,'delivery_fee',v_delivery,'shipping_fee',0,'platform_fee',0,
    'processing_fee',0,'cod_fee',v_cod_fee,'delivery_speed',v_speed,'delivery_speed_fee',v_speed_fee,
    'coupon_discount',v_coupon_discount,'coins_used',v_coins,'total_amount',v_total,
    'patient_id',v_patient_id,'patient_name',v_patient_name);
end;
$function$;

revoke all on function public.create_customer_cod_order_v2(jsonb) from public, anon;
grant execute on function public.create_customer_cod_order_v2(jsonb) to authenticated;
