-- Keep manual UPI orders out of merchant inboxes until Admin verifies the UTR.
-- COD and verified FamGateway orders remain immediately visible to merchants.

drop policy if exists orders_sel on public.orders;
create policy orders_sel
on public.orders
for select
to public
using (
  public.is_admin()
  or user_email = (select auth.email())
  or (
    merchant_id in (
      select m.id
      from public.merchants m
      where m.auth_user_id = (select auth.uid())
         or m.email = (select auth.email())
    )
    and (
      payment_verification_status = 'verified'
      or (
        payment_verification_status is null
        and (
          lower(coalesce(nullif(payment_mode,''), payment_method, '')) ~ '(cod|cash)'
          or lower(coalesce(payment_status,'')) ~ '(paid|success|captured|verified|complete)'
        )
      )
    )
  )
  or rider_id in (
    select r.id
    from public.riders r
    where r.auth_user_id = (select auth.uid())
       or r.email = (select auth.email())
  )
);

create or replace function public.notify_order_role_timeline()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_order text := coalesce(new.order_id, new.id::text);
  v_items text := coalesce(nullif(new.items_text,''), nullif(left(coalesce(new.items::text,''),180),''), 'your product');
  v_rider_uid uuid;
begin
  if tg_op = 'INSERT' then
    if new.merchant_id is not null
       and (
         new.payment_verification_status = 'verified'
         or (
           new.payment_verification_status is null
           and (
             lower(coalesce(nullif(new.payment_mode,''), new.payment_method, '')) ~ '(cod|cash)'
             or lower(coalesce(new.payment_status,'')) ~ '(paid|success|captured|verified|complete)'
           )
         )
       ) then
      insert into public.merchant_notifications
        (merchant_id,title,message,type,category,reference_id,reference_type,is_read,action_url)
      values
        (new.merchant_id,'New order received',
         'Your product ' || v_items || ' has been ordered. Order #' || v_order || ' is waiting for your approval.',
         'order','new_order',new.id,'order',false,'/marchent.html');
    end if;
    return new;
  end if;

  if new.payment_verification_status = 'verified'
     and old.payment_verification_status is distinct from 'verified'
     and new.merchant_id is not null then
    insert into public.merchant_notifications
      (merchant_id,title,message,type,category,reference_id,reference_type,is_read,action_url)
    values
      (new.merchant_id,'UPI payment approved — new order',
       'Admin verified payment for order #' || v_order || '. The order is now available in your order inbox.',
       'order','new_order',new.id,'order',false,'/marchent.html');
  end if;

  if new.rider_id is not null and old.rider_id is distinct from new.rider_id then
    select auth_user_id into v_rider_uid from public.riders where id = new.rider_id;
    insert into public.rider_notifications
      (rider_id,title,message,type,broadcast_to,target,created_by,order_id,deep_link)
    values
      (new.rider_id,'New order assigned',
       'Order #' || v_order || ' has been assigned to you. Please review and accept the delivery.',
       'order','individual','individual','system',v_order,'/rider.html');

    if new.customer_id is not null then
      insert into public.notifications(user_id,type,title,message,order_id,is_read,deep_link)
      values(new.customer_id,'order','Rider assigned',
        'A delivery rider has been assigned to order #' || v_order || '.',
        v_order,false,'/user.html?order=' || v_order);
    end if;
    if new.merchant_id is not null then
      insert into public.merchant_notifications
        (merchant_id,title,message,type,category,reference_id,reference_type,is_read,action_url)
      values(new.merchant_id,'Rider assigned',
        'A rider has been assigned to order #' || v_order || '.',
        'order','rider_assigned',new.id,'order',false,'/marchent.html');
    end if;
  end if;

  if new.status is distinct from old.status then
    if new.merchant_id is not null and lower(coalesce(new.status,'')) in
       ('accepted','processing','packed','shipped','out_for_delivery','delivered','cancelled','rejected') then
      insert into public.merchant_notifications
        (merchant_id,title,message,type,category,reference_id,reference_type,is_read,action_url)
      values(new.merchant_id,'Order status updated',
        'Order #' || v_order || ' status is now ' || replace(lower(new.status),'_',' ') || '.',
        'order','status_update',new.id,'order',false,'/marchent.html');
    end if;

    if new.rider_id is not null and lower(coalesce(new.status,'')) in
       ('shipped','out_for_delivery','delivered','cancelled') then
      insert into public.rider_notifications
        (rider_id,title,message,type,broadcast_to,target,created_by,order_id,deep_link)
      values(new.rider_id,
        case lower(new.status)
          when 'shipped' then 'Order dispatched'
          when 'out_for_delivery' then 'Order out for delivery'
          when 'delivered' then 'Order delivered'
          else 'Order cancelled' end,
        'Order #' || v_order || ' status: ' || replace(lower(new.status),'_',' ') || '.',
        'order','individual','individual','system',v_order,'/rider.html');
    end if;
  end if;
  return new;
end;
$function$;

drop trigger if exists trg_order_role_timeline on public.orders;
create trigger trg_order_role_timeline
after insert or update of status, rider_id, payment_verification_status
on public.orders
for each row execute function public.notify_order_role_timeline();
