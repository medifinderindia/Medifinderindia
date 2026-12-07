-- Keep COD checkout charges identical to the published distance/subtotal fee table.
-- This migration is idempotent; the live project may already have received this patch.
DO $patch$
DECLARE v_def text; v_old text;
BEGIN
 SELECT pg_get_functiondef(p.oid) INTO v_def
 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
 WHERE n.nspname='public' AND p.proname='create_customer_cod_order_v2' LIMIT 1;
 IF v_def IS NULL THEN RAISE EXCEPTION 'COD function not found'; END IF;
 IF position('v_distance_km numeric(10,2)' in v_def)>0 THEN RETURN; END IF;

 v_old := '  v_lon numeric;';
 IF position(v_old in v_def)=0 THEN RAISE EXCEPTION 'COD variable anchor missing'; END IF;
 v_def := replace(v_def,v_old,v_old||E'\n  v_distance_km numeric(10,2);\n  v_shipping numeric(12,2) := 0;\n  v_platform numeric(12,2) := 0;\n  v_processing numeric(12,2) := 0;');

 v_old := '  v_delivery := coalesce((v_result->>''delivery_fee'')::numeric,0);';
 IF position(v_old in v_def)=0 THEN RAISE EXCEPTION 'COD delivery anchor missing'; END IF;
 v_def := replace(v_def,v_old,v_old||E'
  v_distance_km := nullif(p_checkout->>''distance_km'','''')::numeric;
  IF v_distance_km IS NOT NULL AND (v_distance_km < 0 OR v_distance_km > 500) THEN
    RAISE EXCEPTION ''Invalid checkout distance.'' USING errcode = ''22023'';
  END IF;
  -- Same distance/subtotal fee table as getDeliveryFeeTierByDistance() in user.min.js.
  IF v_subtotal < 150 THEN
    IF v_distance_km IS NULL OR v_distance_km > 12 THEN
      v_delivery:=30; v_shipping:=7; v_platform:=4; v_processing:=2;
    ELSIF v_distance_km > 5 THEN
      v_delivery:=20; v_shipping:=5; v_platform:=4; v_processing:=2;
    ELSE
      v_delivery:=5; v_shipping:=2; v_platform:=2; v_processing:=1.50;
    END IF;
  ELSE
    IF v_distance_km IS NULL OR v_distance_km > 12 THEN
      v_delivery:=30; v_shipping:=4; v_platform:=3; v_processing:=2.50;
    ELSIF v_distance_km > 5 THEN
      v_delivery:=15; v_shipping:=3; v_platform:=2.50; v_processing:=3;
    ELSE
      v_delivery:=5; v_shipping:=2; v_platform:=1; v_processing:=1;
    END IF;
  END IF;');

 v_old := '  v_total := round(v_subtotal+v_delivery+v_speed_fee-v_coupon_discount-v_coins,2);';
 IF position(v_old in v_def)=0 THEN RAISE EXCEPTION 'COD total anchor missing'; END IF;
 v_def := replace(v_def,v_old,'  v_total := round(v_subtotal+v_delivery+v_shipping+v_platform+v_processing+v_speed_fee-v_coupon_discount-v_coins,2);');

 v_old := 'shipping_fee=0,';
 IF position(v_old in v_def)=0 THEN RAISE EXCEPTION 'COD shipping update anchor missing'; END IF;
 v_def := replace(v_def,v_old,'shipping_fee=v_shipping,');
 v_old := 'platform_fee=0,';
 IF position(v_old in v_def)=0 THEN RAISE EXCEPTION 'COD platform update anchor missing'; END IF;
 v_def := replace(v_def,v_old,'platform_fee=v_platform,');
 v_old := 'processing_fee=0,';
 IF position(v_old in v_def)=0 THEN RAISE EXCEPTION 'COD processing update anchor missing'; END IF;
 v_def := replace(v_def,v_old,'processing_fee=v_processing,');

 v_old := '''shipping_fee'',0,';
 IF position(v_old in v_def)=0 THEN RAISE EXCEPTION 'COD shipping result anchor missing'; END IF;
 v_def := replace(v_def,v_old,'''shipping_fee'',v_shipping,');
 v_old := '''platform_fee'',0,';
 IF position(v_old in v_def)=0 THEN RAISE EXCEPTION 'COD platform result anchor missing'; END IF;
 v_def := replace(v_def,v_old,'''platform_fee'',v_platform,');
 v_old := '''processing_fee'',0,';
 IF position(v_old in v_def)=0 THEN RAISE EXCEPTION 'COD processing result anchor missing'; END IF;
 v_def := replace(v_def,v_old,'''processing_fee'',v_processing,');

 EXECUTE v_def;
END
$patch$;
