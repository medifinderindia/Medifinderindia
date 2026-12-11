-- Stable ordering lets the storefront rotate verified sponsored products every ten minutes.
create or replace function public.get_active_featured_product_ids()
returns table(product_id bigint)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select distinct m.id as product_id
  from public.promotions p
  join public.featured_promotion_payments fp
    on fp.promotion_id = p.id
   and fp.merchant_id = p.merchant_id
   and fp.status = 'verified'
  join public.medicines m
    on m.id = any(p.applicable_products)
   and m.merchant_id = p.merchant_id
  where p.type = 'featured'
    and p.status = 'active'
    and p.is_active is true
    and p.start_date <= now()
    and p.end_date > now()
    and m.status in ('Approved', 'Active')
    and coalesce(m.stock_qty, 0) > 0
    and public.merchant_is_publicly_listable(m.merchant_id)
    and public.merchant_is_verified(m.merchant_id)
    and public.merchant_may_show_type(m.merchant_id, m.product_type)
    and ((coalesce(m.is_rx, false) = false) or public.merchant_can_sell_rx(m.merchant_id))
  order by m.id;
$$;
