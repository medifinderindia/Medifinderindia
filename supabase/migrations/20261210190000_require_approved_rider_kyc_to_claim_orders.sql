-- Rider UI checks are not an authorization boundary. Require Admin-approved KYC
-- in RLS before an authenticated rider can claim an unassigned delivery order.
drop policy if exists riders_claim_or_update_own_order on public.orders;

create policy riders_claim_or_update_own_order
on public.orders
for update
to authenticated
using (
  (
    status = any (array['broadcasted'::text, 'shipped'::text])
    and rider_id is null
    and coalesce(delivery_partner, 'medifinder'::text) <> 'courier'::text
    and is_rider_user()
    and exists (
      select 1
      from public.riders r
      join public.rider_kyc_application k on k.rider_id = r.id
      where r.auth_user_id = auth.uid()
        and lower(coalesce(k.status,'')) = 'approved'
    )
  )
  or exists (
    select 1 from public.riders r
    where r.id = orders.rider_id and r.auth_user_id = auth.uid()
  )
)
with check (
  exists (
    select 1 from public.riders r
    where r.id = orders.rider_id and r.auth_user_id = auth.uid()
  )
);
