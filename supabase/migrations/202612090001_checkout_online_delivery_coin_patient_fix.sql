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
 v_patient_id text; v_patient_name text; v_coupon public.coupons%rowtype; v_coupon_id uuid; v_coupon_code text; v_coupon_discount numeric:=0; v_coupon_expected numeric:=0; v_coupon_value numeric:=0; v_coupon_max numeric; v_coupon_min numeric:=0; v_coupon_kind text; v_coin integer:=0; v_profile_coins integer:=0; v_rows integer:=0; v_speed numeric:=0;
begin
 select * into d from public.gateway_payment_drafts where id=p_draft_id for update;
 if not found then raise exception 'Draft not found'; end if;
 if d.status='finalized' then return jsonb_build_object('status','finalized','order_id',d.order_id); end if;
 if d.status<>'verified' then raise exception 'Draft payment is not verified'; end if;
 if coalesce(d.utr,'') !~ '^[0-9]{10,16}$' then raise exception 'Verified UTR missing or invalid'; end if;
 if exists(select 1 from public.orders where order_id=d.order_id) then raise exception 'Order ID already exists'; end if;
 p:=d.checkout_payload; c:=p->'customer'; lines:=p->'items'; v_fees:=p->'fees';
 if coalesce(p->>'payment_method','ONLINE')<>'ONLINE' then raise exception 'Invalid gateway payment method'; end if;
 v_name:=trim(coalesce(c->>'name','')); v_phone:=coalesce(c->>'phone',''); v_addr:=trim(coalesce(c->>'address','')); v_pin:=trim(coalesce(c->>'pincode',''));
 if v_name='' or length(v_phone)<>10 or v_phone ~ '[^0-9]' or length(v_addr)<8 or length(v_pin)<>6 or v_pin ~ '[^0-9]' or left(v_pin,1)='0' or jsonb_typeof(lines)<>'array' or jsonb_array_length(lines)=0 then raise exception 'Draft customer/cart data invalid'; end if;
 v_sub:=coalesce((p->>'subtotal')::numeric,0); if v_sub<=0 then raise exception 'Invalid subtotal'; end if;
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
 if v_delivery<0 or v_shipping<>0 or v_platform<>0 or v_processing<>0 or v_speed<0 or v_online_discount<>0
    or (coalesce(p->>'delivery_speed','manual')='manual' and v_speed<>0)
    or (coalesce(p->>'delivery_speed','manual')='sameday' and v_speed<>10)
    or (coalesce(p->>'delivery_speed','manual')='express' and v_speed<>20)
    or coalesce(p->>'delivery_speed','manual') not in ('manual','sameday','express')
    then raise exception 'Fee policy validation failed'; end if;
 select array_agg(distinct (x->>'id')::bigint) into v_ids from jsonb_array_elements(lines) x;
 if v_ids is null then raise exception 'Cart product IDs are invalid'; end if;
 v_capability:=public.get_customer_delivery_capability(v_pin,v_ids);
 if coalesce((v_capability->>'serviceable')::boolean,false) is not true
    or coalesce((v_capability->>'stock_verified')::boolean,false) is not true then
   raise exception 'Delivery zone or stock could not be verified';
 end if;
 v_expected_delivery:=case when v_sub>=499 then 0 else greatest(10,coalesce((v_capability->>'delivery_fee')::numeric,0)) end;
 if abs(v_delivery-v_expected_delivery)>=0.01 then raise exception 'Delivery fee changed; refresh checkout'; end if;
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
 insert into public.orders(order_id,user_id,merchant_id,customer_name,customer_phone,customer_address,address,delivery_address,items_text,items,total,total_amount,final_amount,total_bill,payment_mode,payment_method,payment_status,payment_verification_status,payment_utr,payment_verified_at,status,shipping_fee,delivery_fee,delivery_charge,platform_fee,processing_fee,delivery_speed,delivery_speed_fee,discount,items_img,date_string,patient_id,patient_name)
 values(d.order_id,d.user_id::text,v_merchant,v_name,v_phone,v_addr,v_addr,v_addr,v_text,v_items,v_total,v_total,v_total,v_total::text,'UPI','UPI','Paid','verified',d.utr,d.verified_at,'pending',v_shipping,v_delivery,v_delivery,v_platform,v_processing,coalesce(p->>'delivery_speed','manual'),v_speed,(v_online_discount+v_coupon_discount+v_coin),coalesce((select nullif(btrim(x->>'image_url'),'') from jsonb_array_elements(v_items) x where nullif(btrim(x->>'image_url'),'') is not null limit 1),''),to_char(now(),'DD Month YYYY'),v_patient_id,v_patient_name) returning * into v_order_row;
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
end $function$
;