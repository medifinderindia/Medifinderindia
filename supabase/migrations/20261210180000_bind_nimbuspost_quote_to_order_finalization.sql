-- Bind standard medicine orders to a server-issued NimbusPost quote.
-- The quote is locked, revalidated against live inventory and consumed in the same
-- transaction that creates the order. Any later failure rolls the consumption back.

create or replace function public.consume_nimbuspost_checkout_quote(
  p_quote_id uuid,
  p_user_id uuid,
  p_pin text,
  p_items jsonb,
  p_subtotal numeric,
  p_order_id text
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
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
    return jsonb_build_object('quote_id',v_quote.id,'quote_amount',v_quote.quote_amount,
      'merchant_id',v_quote.merchant_id,'warehouse_id',v_quote.warehouse_id,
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
    where s.quantity <= 0 or coalesce(m.stock_qty,0) < s.quantity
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

  return jsonb_build_object('quote_id',v_quote.id,'quote_amount',v_quote.quote_amount,
    'merchant_id',v_quote.merchant_id,'warehouse_id',v_quote.warehouse_id,
    'subtotal',v_quote.subtotal,'weight_kg',v_quote.weight_kg,'courier_name',v_quote.courier_name);
end;
$function$;

revoke all on function public.consume_nimbuspost_checkout_quote(uuid,uuid,text,jsonb,numeric,text) from public, anon, authenticated;

-- FamGateway: standard delivery must use the exact server quote, not a fixed fee band.
do $$
declare
  v_definition text;
  v_old text;
  v_new text;
begin
  select pg_get_functiondef('public.finalize_gateway_draft(text)'::regprocedure) into v_definition;

  v_old := 'v_patient_id text; v_patient_name text;';
  v_new := 'v_patient_id text; v_patient_name text; v_quote_id uuid; v_quote jsonb;';
  if position(v_new in v_definition)=0 then
    if position(v_old in v_definition)=0 then raise exception 'Gateway finalizer declarations changed; review this migration.'; end if;
    v_definition := replace(v_definition,v_old,v_new);
  end if;

  v_old := 'p:=d.checkout_payload; c:=p->''customer''; lines:=p->''items''; v_fees:=p->''fees'';';
  v_new := 'p:=d.checkout_payload; c:=p->''customer''; lines:=p->''items''; v_fees:=p->''fees''; v_quote_id:=nullif(p->>''nimbuspost_quote_id'','''')::uuid;';
  if position(v_new in v_definition)=0 then
    if position(v_old in v_definition)=0 then raise exception 'Gateway checkout payload anchor changed; review this migration.'; end if;
    v_definition := replace(v_definition,v_old,v_new);
  end if;

  v_old := 'if v_delivery<0 or v_shipping<0 or v_platform<0 or v_processing<0 or v_speed<0 or v_online_discount<>0';
  if position(v_old in v_definition)=0 then raise exception 'Gateway fee validation anchor changed; review this migration.'; end if;
  v_definition := regexp_replace(v_definition,
    'if v_delivery<0.*?then raise exception ''Fee policy validation failed''; end if;',
    'if v_delivery<0 or v_shipping<0 or v_platform<0 or v_processing<0 or v_speed<0 or v_online_discount<>0 or (coalesce(p->>''delivery_speed'',''manual'')=''manual'' and v_quote_id is null) or (coalesce(p->>''delivery_speed'',''manual'')<>''manual'' and v_quote_id is not null) or (coalesce(p->>''delivery_speed'',''manual'')=''manual'' and v_speed<>0) or (coalesce(p->>''delivery_speed'',''manual'')=''sameday'' and v_speed<>10) or (coalesce(p->>''delivery_speed'',''manual'')=''express'' and v_speed<>20) or coalesce(p->>''delivery_speed'',''manual'') not in (''manual'',''sameday'',''express'') or (v_sub>=499 and (v_shipping<>0 or v_platform<>0 or v_processing<>0)) or (v_sub<150 and not ((v_shipping=2 and v_platform=2 and v_processing=1.50) or (v_shipping=5 and v_platform=4 and v_processing=2) or (v_shipping=7 and v_platform=4 and v_processing=2))) or (v_sub>=150 and v_sub<499 and not ((v_shipping=2 and v_platform=1 and v_processing=1) or (v_shipping=3 and v_platform=2.50 and v_processing=3) or (v_shipping=4 and v_platform=3 and v_processing=2.50))) then raise exception ''Fee policy validation failed''; end if;',
    's');
  if position('v_quote_id is null' in v_definition)=0 then raise exception 'Gateway fee validation replacement failed.'; end if;

  v_old := 'if v_merchant is null or v_merchant is distinct from v_maxmerchant then raise exception ''Items belong to different pharmacies; multi-merchant checkout not supported''; end if;';
  v_new := v_old || E'\n if coalesce(p->>''delivery_speed'',''manual'')=''manual'' then\n   v_quote:=public.consume_nimbuspost_checkout_quote(v_quote_id,d.user_id::uuid,v_pin,lines,v_sub,d.order_id);\n   if abs(v_delivery-(v_quote->>''quote_amount'')::numeric)>=0.01 then raise exception ''NimbusPost quote amount does not match the payment draft.''; end if;\n   v_delivery:=(v_quote->>''quote_amount'')::numeric;\n elsif v_quote_id is not null then raise exception ''Fast delivery must not use a NimbusPost standard-delivery quote.''; end if;';
  if position(v_new in v_definition)=0 then
    if position(v_old in v_definition)=0 then raise exception 'Gateway merchant validation anchor changed; review this migration.'; end if;
    v_definition := replace(v_definition,v_old,v_new);
  end if;

  v_old := 'patient_id,patient_name)' || E'\n values(d.order_id';
  v_new := 'patient_id,patient_name,nimbuspost_quote_id,merchant_warehouse_id)' || E'\n values(d.order_id';
  if position(v_new in v_definition)=0 then
    if position(v_old in v_definition)=0 then raise exception 'Gateway order insert column anchor changed; review this migration.'; end if;
    v_definition := replace(v_definition,v_old,v_new);
  end if;
  v_old := 'v_patient_id,v_patient_name) returning * into v_order_row;';
  v_new := 'v_patient_id,v_patient_name,v_quote_id,(v_quote->>''warehouse_id'')::uuid) returning * into v_order_row;';
  if position(v_new in v_definition)=0 then
    if position(v_old in v_definition)=0 then raise exception 'Gateway order insert value anchor changed; review this migration.'; end if;
    v_definition := replace(v_definition,v_old,v_new);
  end if;

  execute v_definition;
end
$$;

-- COD: consume the same quote inside the atomic COD transaction and persist its
-- exact fee and warehouse. The partner COD surcharge remains separate.
do $$
declare
  v_definition text;
  v_old text;
  v_new text;
begin
  select pg_get_functiondef('public.create_customer_cod_order_v2(jsonb)'::regprocedure) into v_definition;

  v_old := '  v_order_id text;';
  v_new := '  v_order_id text;' || E'\n  v_quote_id uuid := nullif(p_checkout->>''nimbuspost_quote_id'','''')::uuid;\n  v_quote jsonb;';
  if position(v_new in v_definition)=0 then
    if position(v_old in v_definition)=0 then raise exception 'COD declaration anchor changed; review this migration.'; end if;
    v_definition := replace(v_definition,v_old,v_new);
  end if;

  v_old := '  v_delivery:=coalesce((v_result->>''delivery_fee'')::numeric,0);';
  v_new := v_old || E'\n  if v_speed=''manual'' then\n    if v_quote_id is null then raise exception ''A live NimbusPost quote is required for standard delivery.''; end if;\n    v_quote:=public.consume_nimbuspost_checkout_quote(v_quote_id,v_uid,v_pin,v_items,v_subtotal,v_order_id);\n    v_delivery:=(v_quote->>''quote_amount'')::numeric;\n  elsif v_quote_id is not null then raise exception ''Fast delivery must not use a NimbusPost standard-delivery quote.''; end if;';
  if position(v_new in v_definition)=0 then
    if position(v_old in v_definition)=0 then raise exception 'COD quote insertion anchor changed; review this migration.'; end if;
    v_definition := replace(v_definition,v_old,v_new);
  end if;

  v_old := 'delivery_charge=v_delivery,total=v_subtotal,total_amount=v_total,final_amount=v_total,';
  v_new := 'delivery_charge=v_delivery,nimbuspost_quote_id=v_quote_id,merchant_warehouse_id=(v_quote->>''warehouse_id'')::uuid,total=v_subtotal,total_amount=v_total,final_amount=v_total,';
  if position(v_new in v_definition)=0 then
    if position(v_old in v_definition)=0 then raise exception 'COD order update anchor changed; review this migration.'; end if;
    v_definition := replace(v_definition,v_old,v_new);
  end if;

  execute v_definition;
end
$$;
