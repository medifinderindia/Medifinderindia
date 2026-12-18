-- Reflect an Admin-confirmed manual refund on the existing order record.
-- No customer-page code changes are needed: the existing order details already read orders.payment_status.
create or replace function public.sync_completed_order_refund_to_order()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if new.status = 'refunded' and old.status is distinct from new.status then
    update public.orders
       set payment_status = 'Refunded',
           payment_note = concat_ws(E'\n', nullif(payment_note,''), 'Refund UTR: ' || new.refund_reference)
     where order_id = new.order_id;

    update public.cancelled_orders
       set status = 'Refunded',
           refund_amount = new.refund_amount,
           refunded_at = coalesce(new.refunded_at, now())
     where order_id = new.order_id;
  end if;
  return new;
end;
$$;

drop trigger if exists trg_sync_completed_order_refund_to_order on public.order_refund_requests;
create trigger trg_sync_completed_order_refund_to_order
after update of status on public.order_refund_requests
for each row
when (new.status = 'refunded' and old.status is distinct from new.status)
execute function public.sync_completed_order_refund_to_order();
