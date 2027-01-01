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

-- Secure saved-address lookup for the authenticated merchant who is creating the order.
create or replace function public.mf_get_customer_addresses_for_merchant(p_user_id uuid)
returns jsonb language plpgsql stable security definer set search_path to ''
as $function$
declare v_addresses jsonb;
begin
  if auth.uid() is null or not exists (
    select 1 from public.merchants m
    where m.auth_user_id=auth.uid()
       or lower(coalesce(m.email,''))=lower(coalesce(auth.email(),''))
  ) then raise exception 'Merchant access required.' using errcode='42501'; end if;
  select coalesce(jsonb_agg(jsonb_build_object(
    'id',a.id,'tag',a.tag,'name',a.name,'phone',a.phone,
    'address1',a.address1,'address2',a.address2,'landmark',a.landmark,
    'city',a.city,'state',a.state,'pincode',a.pincode,'is_default',a.is_default
  ) order by a.is_default desc nulls last,a.created_at desc),'[]'::jsonb)
  into v_addresses from public.user_addresses a where a.user_id=p_user_id;
  return v_addresses;
end;
$function$;
revoke all on function public.mf_get_customer_addresses_for_merchant(uuid) from public,anon;
grant execute on function public.mf_get_customer_addresses_for_merchant(uuid) to authenticated;

-- Idempotent inventory reservations and automatic stock release on cancellation.
create table if not exists public.mf_merchant_order_stock_reservations (
  order_uuid uuid primary key references public.orders(id) on delete cascade,
  order_id text not null, merchant_id bigint not null,
  reserved_at timestamptz not null default now()
);
alter table public.mf_merchant_order_stock_reservations enable row level security;
revoke all on public.mf_merchant_order_stock_reservations from public,anon,authenticated;

create or replace function public.mf_reserve_merchant_order_stock(p_order_id uuid)
returns void language plpgsql security definer set search_path to ''
as $function$
declare v_order record; v_item record;
begin
  if auth.uid() is null then raise exception 'Authentication required' using errcode='28000'; end if;
  select o.id,o.order_id,o.merchant_id into v_order
  from public.orders o join public.merchants m on m.id=o.merchant_id
  where o.id=p_order_id and (m.auth_user_id=auth.uid() or lower(coalesce(m.email,''))=lower(coalesce(auth.email(),'')))
  for update of o;
  if not found then raise exception 'Order does not belong to this merchant.' using errcode='42501'; end if;
  if exists(select 1 from public.mf_merchant_order_stock_reservations r where r.order_uuid=v_order.id) then return; end if;
  for v_item in
    select oi.medicine_id,sum(oi.quantity)::integer qty from public.order_items oi
    where oi.order_id=v_order.order_id and oi.merchant_id=v_order.merchant_id and oi.medicine_id is not null
    group by oi.medicine_id
  loop
    update public.medicines set stock_qty=stock_qty-v_item.qty
    where id=v_item.medicine_id and merchant_id=v_order.merchant_id
      and lower(coalesce(status,'')) in ('approved','active') and coalesce(stock_qty,0)>=v_item.qty;
    if not found then raise exception 'Insufficient stock for one or more products. Refresh inventory and retry.' using errcode='P0001'; end if;
  end loop;
  insert into public.mf_merchant_order_stock_reservations(order_uuid,order_id,merchant_id)
  values(v_order.id,v_order.order_id,v_order.merchant_id) on conflict(order_uuid) do nothing;
end;
$function$;
grant execute on function public.mf_reserve_merchant_order_stock(uuid) to authenticated;

create or replace function public.mf_release_merchant_order_stock_on_cancel()
returns trigger language plpgsql security definer set search_path to ''
as $function$
declare v_reservation record; v_item record;
begin
  if old.status is distinct from 'cancelled' and new.status='cancelled' then
    select * into v_reservation from public.mf_merchant_order_stock_reservations where order_uuid=new.id for update;
    if found then
      for v_item in
        select oi.medicine_id,sum(oi.quantity)::integer qty from public.order_items oi
        where oi.order_id=v_reservation.order_id and oi.merchant_id=v_reservation.merchant_id and oi.medicine_id is not null
        group by oi.medicine_id
      loop
        update public.medicines set stock_qty=coalesce(stock_qty,0)+v_item.qty
        where id=v_item.medicine_id and merchant_id=v_reservation.merchant_id;
      end loop;
      delete from public.mf_merchant_order_stock_reservations where order_uuid=new.id;
    end if;
  end if;
  return new;
end;
$function$;
drop trigger if exists mf_release_merchant_order_stock_after_cancel on public.orders;
create trigger mf_release_merchant_order_stock_after_cancel after update of status on public.orders
for each row execute function public.mf_release_merchant_order_stock_on_cancel();

-- Recalculate the order header from DB-validated item prices, not browser totals.
create or replace function public.mf_sync_custom_order_totals()
returns trigger language plpgsql security definer set search_path to ''
as $function$
declare v_order_id text;
begin
  for v_order_id in select distinct n.order_id from new_rows n loop
    update public.orders o set
      total_amount=x.subtotal,total=x.subtotal,final_amount=x.subtotal,
      total_bill='₹'||to_char(x.subtotal,'FM999999999990.00'),
      items=x.items,items_text=x.items_text
    from (
      select oi.order_id,coalesce(sum(oi.total_price),0)::numeric(12,2) subtotal,
        coalesce(jsonb_agg(jsonb_build_object('id',oi.medicine_id,'name',oi.product_name,
          'qty',oi.quantity,'quantity',oi.quantity,'price',oi.unit_price,'mrp',oi.mrp,
          'is_custom',coalesce(oi.is_custom,false)) order by oi.created_at,oi.id),'[]'::jsonb) items,
        coalesce(string_agg(oi.product_name||' × '||oi.quantity,'; ' order by oi.created_at,oi.id),'') items_text
      from public.order_items oi where oi.order_id=v_order_id group by oi.order_id
    ) x where o.order_id=x.order_id and o.notes='Merchant-assisted order created from Custom Create Order.';
  end loop;
  return null;
end;
$function$;
drop trigger if exists mf_sync_custom_order_totals_after_items on public.order_items;
create trigger mf_sync_custom_order_totals_after_items after insert on public.order_items
referencing new table as new_rows for each statement execute function public.mf_sync_custom_order_totals();

-- Allocate globally unique 12-digit numeric order IDs from a database sequence.
create sequence if not exists public.mf_merchant_order_id_seq
  as bigint minvalue 100000000000 maxvalue 999999999999 start with 100000000000 increment by 1 no cycle;
select setval('public.mf_merchant_order_id_seq',
  greatest(100000000000::bigint,coalesce(max(order_id::bigint)+1,100000000000::bigint)),false)
from public.orders where order_id ~ '^[0-9]{12}$';
create or replace function public.mf_allocate_merchant_order_id()
returns text language plpgsql security definer set search_path to ''
as $function$
begin
  if auth.uid() is null or not exists (
    select 1 from public.merchants m
    where m.auth_user_id=auth.uid()
       or lower(coalesce(m.email,''))=lower(coalesce(auth.email(),''))
  ) then raise exception 'Merchant access required.' using errcode='42501'; end if;
  return nextval('public.mf_merchant_order_id_seq')::text;
end;
$function$;
revoke all on function public.mf_allocate_merchant_order_id() from public,anon;
grant execute on function public.mf_allocate_merchant_order_id() to authenticated;
