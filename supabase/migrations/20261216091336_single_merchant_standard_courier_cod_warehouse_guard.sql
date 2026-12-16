-- Keep the existing COD checkout but enforce one merchant and a verified
-- merchant-owned warehouse. Standard courier checkout may bypass the local
-- MediFinder zone gate only through the authenticated v2 checkout RPC; the
-- live NimbusPost quote remains mandatory and validates the destination PIN.

DO $migration$
DECLARE
  v_def text;
  v_old text;
BEGIN
  SELECT pg_get_functiondef(
    'mf_private.create_customer_cod_order_internal(jsonb,text,text,text,text,text,text,text,text,text,text,uuid,numeric,numeric)'::regprocedure
  ) INTO v_def;

  v_old := $old$  v_prescription_order_id uuid;
begin$old$;
  IF position(v_old in v_def)=0 THEN RAISE EXCEPTION 'COD internal declaration anchor not found'; END IF;
  v_def := replace(v_def, v_old, $new$  v_prescription_order_id uuid;
  v_verified_warehouse_id uuid;
begin$new$);

  v_old := $old$  if not found then
    raise exception 'This PIN code is not in an active approved MediFinder delivery zone.' using errcode = 'P0001';
  end if;$old$;
  IF position(v_old in v_def)=0 THEN RAISE EXCEPTION 'COD local-zone guard anchor not found'; END IF;
  v_def := replace(v_def, v_old, $new$  if not found then
    if current_setting('mf.allow_national_standard', true) is distinct from 'true' then
      raise exception 'This PIN code is not in an active approved MediFinder delivery zone.' using errcode = 'P0001';
    end if;
    v_delivery_fee := 0;
  end if;$new$);

  v_old := $old$  end loop;

  if v_item_count<1 then$old$;
  IF position(v_old in v_def)=0 THEN RAISE EXCEPTION 'COD post-loop anchor not found'; END IF;
  v_def := replace(v_def, v_old, $new$  end loop;

  if (select count(distinct (line->>'merchant_id')::bigint)
      from jsonb_array_elements(v_lines) as line) <> 1 then
    raise exception 'Please order products from one merchant at a time. Clear your cart or choose products from the same merchant.' using errcode = 'P0001';
  end if;

  select w.id into v_verified_warehouse_id
  from public.merchant_warehouses w
  where w.merchant_id = v_primary_merchant_id
    and lower(coalesce(w.status,'')) = 'verified'
  order by w.reviewed_at desc nulls last, w.created_at desc
  limit 1;
  if v_verified_warehouse_id is null then
    raise exception 'The selected merchant has no Admin-verified active warehouse. Order dispatch is blocked.' using errcode = 'P0001';
  end if;

  if v_item_count<1 then$new$);

  v_old := $old$      delivery_speed,delivery_partner,eta_minutes,transit_mode,delivery_secure_code,notes,user_lat,user_lon,merchant_id
    ) values($old$;
  IF position(v_old in v_def)=0 THEN RAISE EXCEPTION 'COD order insert columns anchor not found'; END IF;
  v_def := replace(v_def, v_old, $new$      delivery_speed,delivery_partner,eta_minutes,transit_mode,delivery_secure_code,notes,user_lat,user_lon,merchant_id,merchant_warehouse_id
    ) values($new$);

  v_old := $old$      p_user_lat,p_user_lon,v_primary_merchant_id
    ) returning * into v_inserted;$old$;
  IF position(v_old in v_def)=0 THEN RAISE EXCEPTION 'COD order insert values anchor not found'; END IF;
  v_def := replace(v_def, v_old, $new$      p_user_lat,p_user_lon,v_primary_merchant_id,v_verified_warehouse_id
    ) returning * into v_inserted;$new$);

  EXECUTE v_def;

  SELECT pg_get_functiondef('public.create_customer_cod_order_v2(jsonb)'::regprocedure) INTO v_def;
  v_old := $old$  v_result:=public.create_customer_cod_order(v_items,v_name,v_phone,v_house,v_area,v_landmark,v_city,v_state,v_pin,
    v_patient_name,v_prescription_path,v_request_id,v_lat,v_lon);$old$;
  IF position(v_old in v_def)=0 THEN RAISE EXCEPTION 'COD v2 internal call anchor not found'; END IF;
  v_def := replace(v_def, v_old, $new$  perform set_config('mf.allow_national_standard', case when v_speed='manual' then 'true' else 'false' end, true);
  v_result:=public.create_customer_cod_order(v_items,v_name,v_phone,v_house,v_area,v_landmark,v_city,v_state,v_pin,
    v_patient_name,v_prescription_path,v_request_id,v_lat,v_lon);$new$);

  EXECUTE v_def;
END
$migration$;
