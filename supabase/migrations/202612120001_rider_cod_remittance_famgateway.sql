-- Rider COD remittance: the full customer COD amount is remitted to MediFinder.
-- Rider delivery earnings stay in the existing riders_wallet and are not deducted here.
create table if not exists public.rider_cod_remittance_payments (
  id uuid primary key default gen_random_uuid(),
  rider_id bigint not null references public.riders(id) on delete restrict,
  auth_user_id uuid not null references auth.users(id) on delete restrict,
  amount numeric(12,2) not null check (amount > 0),
  order_ids text[] not null check (cardinality(order_ids) > 0),
  status text not null default 'pending' check (status in ('pending','gateway_opened','verified','failed')),
  gateway_order_id text unique,
  payment_url text,
  utr text,
  created_at timestamptz not null default now(),
  verified_at timestamptz
);
create index if not exists rider_cod_remittance_rider_status_idx
  on public.rider_cod_remittance_payments(rider_id,status,created_at desc);
alter table public.rider_cod_remittance_payments enable row level security;
drop policy if exists rider_cod_remittance_select_own on public.rider_cod_remittance_payments;
create policy rider_cod_remittance_select_own on public.rider_cod_remittance_payments
  for select to authenticated using (auth_user_id = (select auth.uid()));
drop policy if exists rider_cod_remittance_admin_select on public.rider_cod_remittance_payments;
create policy rider_cod_remittance_admin_select on public.rider_cod_remittance_payments
  for select to authenticated using (public.is_admin());
grant select on public.rider_cod_remittance_payments to authenticated;

create or replace function public.create_rider_cod_remittance()
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  uid uuid := auth.uid();
  rid bigint;
  pid uuid;
  due numeric(12,2);
  ids text[];
begin
  if uid is null then raise exception 'Authentication required'; end if;
  select id into rid from public.riders where auth_user_id=uid for update;
  if rid is null then raise exception 'Rider account not found'; end if;

  select id, amount into pid, due
  from public.rider_cod_remittance_payments
  where rider_id=rid and status in ('pending','gateway_opened')
  order by created_at desc limit 1;
  if pid is not null then
    return jsonb_build_object('payment_id',pid,'amount',due,'status','resume');
  end if;

  select array_agg(o.order_id order by o.delivered_at nulls last, o.updated_at),
         round(sum(case when coalesce(o.total_amount,0)>0 then o.total_amount
                        when coalesce(o.final_amount,0)>0 then o.final_amount
                        when coalesce(o.total,0)>0 then o.total else 0 end),2)
    into ids,due
  from public.orders o
  where o.rider_id=rid
    and lower(coalesce(o.status,''))='delivered'
    and (lower(trim(coalesce(o.payment_mode,''))) in ('cod','cash','cash on delivery')
      or lower(trim(coalesce(o.payment_method,''))) in ('cod','cash','cash on delivery'))
    and coalesce(o.order_id,'') <> ''
    and (coalesce(o.total_amount,0)>0 or coalesce(o.final_amount,0)>0 or coalesce(o.total,0)>0)
    and not exists (
      select 1 from public.rider_cod_remittance_payments p
      where p.rider_id=rid and p.status='verified' and o.order_id=any(p.order_ids)
    );
  if coalesce(cardinality(ids),0)=0 or coalesce(due,0)<=0 then
    raise exception 'No outstanding delivered COD collections';
  end if;
  insert into public.rider_cod_remittance_payments(rider_id,auth_user_id,amount,order_ids,status)
  values(rid,uid,due,ids,'pending') returning id into pid;
  return jsonb_build_object('payment_id',pid,'amount',due,'status','pending','order_count',cardinality(ids));
end
$$;
revoke all on function public.create_rider_cod_remittance() from public,anon;
grant execute on function public.create_rider_cod_remittance() to authenticated;
