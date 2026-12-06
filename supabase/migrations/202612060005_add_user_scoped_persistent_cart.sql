create table if not exists public.user_cart_items (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  medicine_id bigint not null references public.medicines(id) on delete cascade,
  quantity integer not null check (quantity between 1 and 20),
  rx_verified boolean not null default false,
  prescription_url text,
  updated_at timestamptz not null default now(),
  unique(user_id, medicine_id)
);
alter table public.user_cart_items enable row level security;
drop policy if exists "users_read_own_cart_items" on public.user_cart_items;
create policy "users_read_own_cart_items" on public.user_cart_items
  for select to authenticated using (user_id = auth.uid());
revoke all on public.user_cart_items from anon, authenticated;

create or replace function public.get_customer_cart()
returns jsonb language plpgsql security definer set search_path = ''
as $function$
declare v_uid uuid := auth.uid(); v_cart jsonb;
begin
  if v_uid is null then raise exception 'Authentication required' using errcode='28000'; end if;
  select coalesce(jsonb_agg(jsonb_build_object(
    'id',m.id,'name',coalesce(nullif(m.product_name,''),m.name,'Healthcare product'),
    'price',case when coalesce(m.selling_price,0)>0 then m.selling_price when coalesce(m.unit_price,0)>0 then m.unit_price else coalesce(m.mrp,0) end,
    'mrp',coalesce(m.mrp,case when coalesce(m.selling_price,0)>0 then m.selling_price when coalesce(m.unit_price,0)>0 then m.unit_price else 0 end),
    'img',coalesce(m.image_url,''),'qty',c.quantity,
    'isRx',(coalesce(m.is_rx,false) or lower(coalesce(m.prescription_req,'')) in ('yes','true','required')),
    'rxVerified',c.rx_verified,'prescriptionUrl',c.prescription_url,
    'merchantId',m.merchant_id,'weight',coalesce(m.weight_kg,0.5),'stockQty',coalesce(m.stock_qty,0)
  ) order by c.updated_at desc),'[]'::jsonb)
  into v_cart from public.user_cart_items c join public.medicines m on m.id=c.medicine_id where c.user_id=v_uid;
  return v_cart;
end;
$function$;

create or replace function public.sync_customer_cart(p_items jsonb)
returns jsonb language plpgsql security definer set search_path = ''
as $function$
declare v_uid uuid := auth.uid(); v_item record; v_stock integer; v_status text; v_visible boolean; v_count integer:=0;
begin
  if v_uid is null then raise exception 'Authentication required' using errcode='28000'; end if;
  if p_items is null or jsonb_typeof(p_items)<>'array' or jsonb_array_length(p_items)>40 then raise exception 'Invalid cart payload.' using errcode='22023'; end if;
  for v_item in select x.medicine_id,x.quantity,coalesce(x.rx_verified,false) rx_verified,x.prescription_url
    from jsonb_to_recordset(p_items) as x(medicine_id bigint,quantity integer,rx_verified boolean,prescription_url text)
  loop
    if v_item.medicine_id is null or v_item.quantity is null or v_item.quantity<1 or v_item.quantity>20 then raise exception 'Cart contains an invalid product or quantity.' using errcode='22023'; end if;
    select coalesce(stock_qty,0),lower(coalesce(status,'')),coalesce(is_visible,true) into v_stock,v_status,v_visible
    from public.medicines where id=v_item.medicine_id for update;
    if not found or v_status not in ('active','approved') or not v_visible then raise exception 'A cart product is no longer available.' using errcode='P0001'; end if;
    if v_stock<v_item.quantity then raise exception 'Cart quantity exceeds current stock.' using errcode='P0001'; end if;
  end loop;
  delete from public.user_cart_items where user_id=v_uid;
  insert into public.user_cart_items(user_id,medicine_id,quantity,rx_verified,prescription_url,updated_at)
  select v_uid,x.medicine_id,x.quantity,coalesce(x.rx_verified,false),nullif(x.prescription_url,''),now()
  from jsonb_to_recordset(p_items) as x(medicine_id bigint,quantity integer,rx_verified boolean,prescription_url text);
  get diagnostics v_count=row_count;
  return jsonb_build_object('success',true,'item_count',v_count);
end;
$function$;
revoke all on function public.get_customer_cart() from public,anon;
revoke all on function public.sync_customer_cart(jsonb) from public,anon;
grant execute on function public.get_customer_cart() to authenticated;
grant execute on function public.sync_customer_cart(jsonb) to authenticated;
