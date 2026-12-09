-- Fix public catalogue RLS: avoid direct anon SELECT on private merchant identity columns.
-- The previous medicines policies queried public.merchants directly, causing HTTP 401
-- (permission denied for table merchants) for every public medicine catalogue request.

create or replace function public.merchant_is_current_user(p_merchant bigint)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1
    from public.merchants m
    where m.id = p_merchant
      and (
        m.auth_user_id = (select auth.uid())
        or lower(coalesce(m.email, '')) = lower(coalesce((select auth.email()), ''))
      )
  );
$$;

revoke all on function public.merchant_is_current_user(bigint) from public;
grant execute on function public.merchant_is_current_user(bigint) to anon, authenticated;

create or replace function public.merchant_is_publicly_listable(p_merchant bigint)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $
  select exists (
    select 1
    from public.merchants m
    where m.id = p_merchant
      and lower(coalesce(m.status, '')) in ('active', 'approved')
      and lower(coalesce(m.license_status, '')) in ('verified', 'approved')
  );
$;

revoke all on function public.merchant_is_publicly_listable(bigint) from public;
grant execute on function public.merchant_is_publicly_listable(bigint) to anon, authenticated;

drop policy if exists meds_sel on public.medicines;
create policy meds_sel
on public.medicines
for select
to public
using (
  (
    status = any (array['Approved'::text, 'Active'::text])
    and public.merchant_is_publicly_listable(merchant_id)
    and public.merchant_is_verified(merchant_id)
    and public.merchant_may_show_type(merchant_id, product_type)
    and (
      coalesce(is_rx, false) = false
      or public.merchant_can_sell_rx(merchant_id)
    )
  )
  or (select public.is_admin())
  or public.merchant_is_current_user(merchant_id)
);

drop policy if exists meds_all on public.medicines;
create policy meds_all
on public.medicines
for all
to public
using (
  (select public.is_admin())
  or public.merchant_is_current_user(merchant_id)
)
with check (
  (select public.is_admin())
  or public.merchant_is_current_user(merchant_id)
);
