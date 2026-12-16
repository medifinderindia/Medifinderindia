-- Keep the existing ₹499+ free-delivery threshold and align the customer-facing
-- NimbusPost amount with the server-side quote ledger. The actual courier cost
-- remains stored separately for MediFinder's courier expense/settlement records.
DO $migration$
DECLARE
  v_def text;
  v_old text := 'case when v_quote.quote_amount>=100 then 60 else greatest(0,v_quote.quote_amount-30) end';
  v_new text := 'case when v_quote.subtotal>=499 then 0 when v_quote.quote_amount>=100 then 60 else greatest(0,v_quote.quote_amount-30) end';
BEGIN
  SELECT pg_get_functiondef(
    'public.consume_nimbuspost_checkout_quote(uuid,uuid,text,jsonb,numeric,text)'::regprocedure
  ) INTO v_def;
  IF position(v_old in v_def)=0 THEN
    RAISE EXCEPTION 'NimbusPost customer charge formula anchor not found';
  END IF;
  v_def := replace(v_def, v_old, v_new);
  EXECUTE v_def;
END
$migration$;
