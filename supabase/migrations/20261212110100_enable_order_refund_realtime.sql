do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname='supabase_realtime'
      and schemaname='public'
      and tablename='order_refund_requests'
  ) then
    alter publication supabase_realtime add table public.order_refund_requests;
  end if;
end $$;