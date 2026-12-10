-- Preserve the complete server-calculated COD fee breakdown in the v2 checkout RPC.
-- The underlying private COD creator already derives delivery/shipping/platform/
-- processing fees from the approved service zone. The wrapper must not overwrite
-- those fields or apply a second minimum delivery charge.
begin;

do $$
declare
  v_definition text;
  v_old text;
  v_new text;
begin
  select pg_get_functiondef('public.create_customer_cod_order_v2(jsonb)'::regprocedure)
    into v_definition;

  v_old := E'  v_subtotal numeric(12,2);\n  v_delivery numeric(12,2);\n  v_cod_fee numeric(12,2) := 11;';
  v_new := E'  v_subtotal numeric(12,2);\n  v_delivery numeric(12,2);\n  v_shipping numeric(12,2);\n  v_platform numeric(12,2);\n  v_processing numeric(12,2);\n  v_cod_fee numeric(12,2) := 11;';
  if position(v_new in v_definition) = 0 then
    if position(v_old in v_definition) = 0 then
      raise exception 'COD v2 variable declaration changed; review migration.';
    end if;
    v_definition := replace(v_definition, v_old, v_new);
  end if;

  v_old := 'v_delivery:=greatest(10,coalesce((v_result->>''delivery_fee'')::numeric,0));';
  v_new := 'v_delivery:=coalesce((v_result->>''delivery_fee'')::numeric,0); v_shipping:=coalesce((v_result->>''shipping_fee'')::numeric,0); v_platform:=coalesce((v_result->>''platform_fee'')::numeric,0); v_processing:=coalesce((v_result->>''processing_fee'')::numeric,0);';
  if position(v_new in v_definition) = 0 then
    if position(v_old in v_definition) = 0 then
      raise exception 'COD v2 fee extraction changed; review migration.';
    end if;
    v_definition := replace(v_definition, v_old, v_new);
  end if;

  v_old := 'v_total:=round(v_subtotal+v_delivery+v_cod_fee+v_speed_fee-v_coupon_discount-v_coins,2);';
  v_new := 'v_total:=round(v_subtotal+v_delivery+v_shipping+v_platform+v_processing+v_cod_fee+v_speed_fee-v_coupon_discount-v_coins,2);';
  if position(v_new in v_definition) = 0 then
    if position(v_old in v_definition) = 0 then
      raise exception 'COD v2 total calculation changed; review migration.';
    end if;
    v_definition := replace(v_definition, v_old, v_new);
  end if;

  v_old := E'shipping_fee=0,platform_fee=0,processing_fee=0,cod_fee=v_cod_fee,';
  v_new := E'shipping_fee=v_shipping,platform_fee=v_platform,processing_fee=v_processing,cod_fee=v_cod_fee,';
  if position(v_new in v_definition) = 0 then
    if position(v_old in v_definition) = 0 then
      raise exception 'COD v2 order fee update changed; review migration.';
    end if;
    v_definition := replace(v_definition, v_old, v_new);
  end if;

  v_old := E'''delivery_fee'',v_delivery,''shipping_fee'',0,''platform_fee'',0,\n    ''processing_fee'',0,''cod_fee'',v_cod_fee';
  v_new := E'''delivery_fee'',v_delivery,''shipping_fee'',v_shipping,''platform_fee'',v_platform,\n    ''processing_fee'',v_processing,''cod_fee'',v_cod_fee';
  if position(v_new in v_definition) = 0 then
    if position(v_old in v_definition) = 0 then
      raise exception 'COD v2 response fee breakdown changed; review migration.';
    end if;
    v_definition := replace(v_definition, v_old, v_new);
  end if;

  execute v_definition;
end
$$;

commit;
