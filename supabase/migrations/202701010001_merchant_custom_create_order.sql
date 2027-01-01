-- Merchant-assisted custom order items.
-- Keep inventory-backed item price verification unchanged; permit manually entered
-- items only when the authenticated merchant owns the parent order.
drop policy if exists merchant_custom_order_items_insert on public.order_items;
create policy merchant_custom_order_items_insert
on public.order_items
for insert to authenticated
with check (
  medicine_id is null
  and coalesce(is_custom,false) = true
  and exists (
    select 1
    from public.merchants m
    join public.orders o on o.merchant_id = m.id
    where o.order_id = order_items.order_id
      and o.merchant_id = order_items.merchant_id
      and (
        m.auth_user_id = auth.uid()
        or lower(coalesce(m.email,'')) = lower(coalesce(auth.email(),''))
      )
  )
);

create or replace function public.guard_order_item_financial_fields()
returns trigger
language plpgsql
set search_path to ''
as $function$
declare
  v_price numeric(12,2);
  v_merchant bigint;
  v_product_id bigint;
begin
  if auth.uid() is not null and not public.is_admin() then
    if tg_op = 'UPDATE' then
      if new.order_id is distinct from old.order_id
         or new.merchant_id is distinct from old.merchant_id
         or new.medicine_id is distinct from old.medicine_id
         or new.quantity is distinct from old.quantity
         or new.unit_price is distinct from old.unit_price
         or new.total_price is distinct from old.total_price
         or new.price is distinct from old.price
         or new.total is distinct from old.total
         or new.discount is distinct from old.discount
         or new.tax is distinct from old.tax then
        raise exception 'Order item price and quantity are locked after checkout.'
          using errcode = '42501';
      end if;
    elsif tg_op = 'INSERT' then
      if new.medicine_id is null and coalesce(new.is_custom,false) then
        if nullif(btrim(coalesce(new.product_name,new.name,'')),'') is null
           or coalesce(new.quantity,0) < 1
           or coalesce(new.unit_price,0) <= 0
           or new.merchant_id is null
           or not exists (
             select 1
             from public.orders o
             join public.merchants m on m.id=o.merchant_id
             where o.order_id=new.order_id
               and o.merchant_id=new.merchant_id
               and (m.auth_user_id=auth.uid() or lower(coalesce(m.email,''))=lower(coalesce(auth.email(),'')))
           ) then
          raise exception 'Custom order item is invalid or is not linked to your merchant order.' using errcode='42501';
        end if;
        new.product_name:=btrim(coalesce(new.product_name,new.name));
        new.name:=new.product_name;
        new.unit_price:=round(new.unit_price,2);
        new.price:=new.unit_price;
        new.total_price:=round(new.unit_price*new.quantity,2);
        new.total:=new.total_price;
        return new;
      end if;
      select m.id, coalesce(m.selling_price,m.unit_price), m.merchant_id
        into v_product_id, v_price, v_merchant
      from public.medicines m
      where m.admin_approved is true
        and lower(coalesce(m.status,'')) in ('approved','active')
        and (
          (new.medicine_id is not null and m.id = new.medicine_id)
          or (
            new.medicine_id is null
            and lower(trim(m.product_name)) = lower(trim(new.product_name))
            and (new.merchant_id is null or m.merchant_id = new.merchant_id)
          )
        )
      order by case when m.id = new.medicine_id then 0 else 1 end, m.id
      limit 1;
      if not found then raise exception 'Unable to verify the approved product price. Refresh the cart and try again.'; end if;
      if new.merchant_id is not null and new.merchant_id is distinct from v_merchant then
        raise exception 'Order item merchant does not match the approved product owner.';
      end if;
      new.medicine_id := v_product_id;
      new.merchant_id := v_merchant;
      new.unit_price := v_price;
      new.price := v_price;
      new.total_price := round(v_price * greatest(coalesce(new.quantity,1),1),2);
      new.total := new.total_price;
    end if;
  end if;
  return new;
end;
$function$;

-- Prescription uploads are stored in the private customer-prescriptions bucket.
-- The path is <customer-user-id>/<order-uuid>/<random-file> and access is scoped
-- to the customer owner and the merchant that owns the parent order.
drop policy if exists merchant_custom_order_prescriptions_insert on storage.objects;
create policy merchant_custom_order_prescriptions_insert
on storage.objects for insert to authenticated
with check (
  bucket_id = 'customer-prescriptions'
  and exists (
    select 1 from public.orders o
    join public.merchants m on m.id=o.merchant_id
    where o.id::text = (storage.foldername(name))[2]
      and o.user_id = (storage.foldername(name))[1]
      and (m.auth_user_id=auth.uid() or lower(coalesce(m.email,''))=lower(coalesce(auth.email(),'')))
  )
);
drop policy if exists merchant_custom_order_prescriptions_read on storage.objects;
create policy merchant_custom_order_prescriptions_read
on storage.objects for select to authenticated
using (
  bucket_id = 'customer-prescriptions'
  and exists (
    select 1 from public.orders o
    join public.merchants m on m.id=o.merchant_id
    where o.prescription_url = name
      and o.id::text = (storage.foldername(name))[2]
      and o.user_id = (storage.foldername(name))[1]
      and (m.auth_user_id=auth.uid() or lower(coalesce(m.email,''))=lower(coalesce(auth.email(),'')))
  )
);

-- Reserve all inventory-backed lines atomically. If any item lacks stock, the
-- function raises and the whole reservation transaction is rolled back.
create or replace function public.mf_reserve_merchant_order_stock(p_order_id uuid)
returns void
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_order record;
  v_item record;
begin
  if auth.uid() is null then
    raise exception 'Authentication required' using errcode='28000';
  end if;
  select o.id,o.order_id,o.merchant_id into v_order
  from public.orders o
  join public.merchants m on m.id=o.merchant_id
  where o.id=p_order_id
    and (m.auth_user_id=auth.uid() or lower(coalesce(m.email,''))=lower(coalesce(auth.email(),'')))
  for update of o;
  if not found then
    raise exception 'Order does not belong to this merchant.' using errcode='42501';
  end if;
  for v_item in
    select oi.medicine_id, sum(oi.quantity)::integer as qty
    from public.order_items oi
    where oi.order_id=v_order.order_id
      and oi.merchant_id=v_order.merchant_id
      and oi.medicine_id is not null
    group by oi.medicine_id
  loop
    update public.medicines
       set stock_qty=stock_qty-v_item.qty
     where id=v_item.medicine_id
       and merchant_id=v_order.merchant_id
       and lower(coalesce(status,'')) in ('approved','active')
       and coalesce(stock_qty,0)>=v_item.qty;
    if not found then
      raise exception 'Insufficient stock for one or more products. Refresh inventory and retry.' using errcode='P0001';
    end if;
  end loop;
end;
$function$;
grant execute on function public.mf_reserve_merchant_order_stock(uuid) to authenticated;
