-- A local 30-minute / same-day COD order has no NimbusPost quote.
-- Preserve the merchant's verified warehouse selected by the internal COD
-- creator instead of overwriting it with NULL during checkout bill finalization.
DO $migration$
DECLARE
  v_def text;
  v_old text := 'merchant_warehouse_id=(v_quote->>''warehouse_id'')::uuid,total=';
  v_new text := 'merchant_warehouse_id=coalesce((v_quote->>''warehouse_id'')::uuid,merchant_warehouse_id),total=';
BEGIN
  SELECT pg_get_functiondef('public.create_customer_cod_order_v2(jsonb)'::regprocedure) INTO v_def;
  IF position(v_old in v_def)=0 THEN
    RAISE EXCEPTION 'COD warehouse preservation anchor not found';
  END IF;
  v_def := replace(v_def,v_old,v_new);
  EXECUTE v_def;
END
$migration$;
