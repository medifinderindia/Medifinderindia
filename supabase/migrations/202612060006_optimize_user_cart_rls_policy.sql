-- Keep the user-scoped cart read policy efficient by evaluating auth.uid() once per query.
drop policy if exists users_read_own_cart_items on public.user_cart_items;
create policy users_read_own_cart_items
  on public.user_cart_items
  for select
  to authenticated
  using (user_id = (select auth.uid()));
