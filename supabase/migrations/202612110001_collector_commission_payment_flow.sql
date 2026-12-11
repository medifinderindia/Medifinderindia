-- COD-only sample collector commission remittance and FamGateway receipt ledger.
-- Online orders retain the platform commission from the customer payment and are
-- never included in the collector's FamGateway commission due.

create table if not exists public.collector_commission_payments (
  id uuid primary key default gen_random_uuid(),
  collector_id uuid not null references public.sample_collectors(id),
  auth_user_id uuid not null references auth.users(id),
  amount numeric(12,2) not null check (amount > 0),
  status text not null default 'pending'
    check (status in ('pending','gateway_opened','verified','failed')),
  gateway_order_id text unique,
  payment_url text,
  utr text,
  created_at timestamptz not null default now(),
  verified_at timestamptz
);

alter table public.collector_earnings
  add column if not exists payment_mode text,
  add column if not exists commission_payment_id uuid
    references public.collector_commission_payments(id);

create index if not exists collector_commission_payments_collector_status_created_idx
  on public.collector_commission_payments(collector_id,status,created_at desc);

alter table public.collector_commission_payments enable row level security;
drop policy if exists collector_commission_payments_select_own on public.collector_commission_payments;
create policy collector_commission_payments_select_own
  on public.collector_commission_payments for select to authenticated
  using (auth_user_id = (select auth.uid()));
drop policy if exists collector_commission_payments_admin_select on public.collector_commission_payments;
create policy collector_commission_payments_admin_select
  on public.collector_commission_payments for select to authenticated
  using (public.is_admin());
grant select on public.collector_commission_payments to authenticated;

insert into public.commission_rules(partner_type,partner_id,rate_type,rate,note,is_active)
select 'lab',null,'percent',4,'Default Lab / Blood Collector commission',true
where not exists (
  select 1 from public.commission_rules
  where partner_type='lab' and partner_id is null and is_active=true
);

create or replace function public.create_collector_commission_payment()
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  cid uuid;
  uid uuid := auth.uid();
  due numeric;
  pid uuid;
begin
  if uid is null then raise exception 'Authentication required'; end if;
  select id into cid from public.sample_collectors where auth_user_id=uid and active=true;
  if cid is null then raise exception 'Active collector account not found'; end if;

  perform id from public.collector_earnings
  where collector_id=cid
    and commission_payment_id is null
    and regexp_replace(lower(trim(coalesce(payment_mode,''))),'[_-]+',' ','g') in ('cod','cash','cash on delivery')
    and coalesce(status,'pending') not in ('rejected','paid')
  for update;

  select round(coalesce(sum(commission_amount),0),2) into due
  from public.collector_earnings
  where collector_id=cid
    and commission_payment_id is null
    and regexp_replace(lower(trim(coalesce(payment_mode,''))),'[_-]+',' ','g') in ('cod','cash','cash on delivery')
    and coalesce(status,'pending') not in ('rejected','paid');

  if due<=0 then raise exception 'No outstanding COD company commission'; end if;

  insert into public.collector_commission_payments(collector_id,auth_user_id,amount,status)
  values(cid,uid,due,'pending') returning id into pid;

  update public.collector_earnings set commission_payment_id=pid
  where collector_id=cid
    and commission_payment_id is null
    and regexp_replace(lower(trim(coalesce(payment_mode,''))),'[_-]+',' ','g') in ('cod','cash','cash on delivery')
    and coalesce(status,'pending') not in ('rejected','paid');

  return jsonb_build_object('payment_id',pid,'amount',due);
end
$function$;

revoke all on function public.create_collector_commission_payment() from public,anon;
grant execute on function public.create_collector_commission_payment() to authenticated;

do $migration$
declare
  v_def text;
  v_old text := 'v_payment_mode := case when lower(coalesce(b.payment_method,b.payment_mode,''cash'')) in (''cash'',''cod'') then ''COD'' else ''Online'' end;';
  v_new text := 'v_payment_mode := case when lower(trim(coalesce(b.payment_method,b.payment_mode,''cash''))) in (''cash'',''cod'',''cash on delivery'') or lower(trim(coalesce(b.payment_method,b.payment_mode,''cash''))) like ''cash %'' then ''COD'' else ''Online'' end;';
begin
  select pg_get_functiondef(p.oid) into v_def
  from pg_proc p join pg_namespace n on n.oid=p.pronamespace
  where n.nspname='public' and p.proname='collector_upload_report'
    and pg_get_function_identity_arguments(p.oid)='p_id uuid, p_path text';
  if v_def is null then raise exception 'collector_upload_report(uuid,text) not found'; end if;
  if position(v_old in v_def)>0 then execute replace(v_def,v_old,v_new); end if;
end
$migration$;
