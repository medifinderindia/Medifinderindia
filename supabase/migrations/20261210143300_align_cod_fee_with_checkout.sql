-- Keep the database COD surcharge aligned with the customer checkout.
-- The frontend and displayed order breakdown use INR 11; the existing
-- security-definer RPC had a stale INR 10 constant.
begin;

do $$
declare
  v_definition text;
  v_old text := 'v_cod_fee numeric(12,2) := 10;';
  v_new text := 'v_cod_fee numeric(12,2) := 11;';
begin
  select pg_get_functiondef('public.create_customer_cod_order_v2(jsonb)'::regprocedure)
    into v_definition;

  if position(v_new in v_definition) > 0 then
    -- Already aligned; safe for environments where the fix was applied manually.
    return;
  end if;

  if position(v_old in v_definition) = 0 then
    raise exception 'COD fee definition changed unexpectedly; review this migration before applying.';
  end if;

  v_definition := replace(v_definition, v_old, v_new);
  execute v_definition;
end
$$;

commit;
