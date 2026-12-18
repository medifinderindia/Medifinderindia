-- Prescription dispatch queue: additive and backwards-compatible.
-- This migration is staged on the feature branch; it is not applied to production.
alter table public.prescription_orders
  add column if not exists request_mode text not null default 'marketplace',
  add column if not exists requested_shop_id bigint,
  add column if not exists assigned_merchant_id bigint,
  add column if not exists assignment_expires_at timestamptz,
  add column if not exists assignment_attempt integer not null default 0,
  add column if not exists assignment_history jsonb not null default '[]'::jsonb,
  add column if not exists last_assignment_at timestamptz,
  add column if not exists prescription_verified_at timestamptz,
  add column if not exists prescription_verified_by uuid;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'prescription_orders_request_mode_check') then
    alter table public.prescription_orders
      add constraint prescription_orders_request_mode_check
      check (request_mode in ('marketplace','shop_only'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'prescription_orders_requested_shop_fkey') then
    alter table public.prescription_orders
      add constraint prescription_orders_requested_shop_fkey
      foreign key (requested_shop_id) references public.merchants(id);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'prescription_orders_assigned_shop_fkey') then
    alter table public.prescription_orders
      add constraint prescription_orders_assigned_shop_fkey
      foreign key (assigned_merchant_id) references public.merchants(id);
  end if;
end $$;

create index if not exists prescription_orders_queue_idx
  on public.prescription_orders (status, assignment_expires_at, created_at);

create index if not exists prescription_orders_assigned_merchant_idx
  on public.prescription_orders (assigned_merchant_id, status);

-- Selects one eligible licensed pharmacy at a time. Shop-only requests never
-- fall back to another merchant. Marketplace ranking is based on completed
-- orders first, then verified product-review rating, then review volume.
create or replace function public.mf_assign_next_prescription_merchant(p_request_id uuid)
returns bigint
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_request public.prescription_orders%rowtype;
  v_merchant_id bigint;
begin
  select * into v_request
  from public.prescription_orders
  where id = p_request_id
  for update;

  if not found or v_request.status not in ('pending','queued','awaiting_merchant') then
    return null;
  end if;

  if v_request.assignment_expires_at is not null
     and v_request.assignment_expires_at > now()
     and v_request.assigned_merchant_id is not null then
    return v_request.assigned_merchant_id;
  end if;

  if v_request.request_mode = 'shop_only' then
    select m.id into v_merchant_id
    from public.merchants m
    where m.id = v_request.requested_shop_id
      and lower(coalesce(m.status,'')) in ('active','approved')
      and lower(coalesce(m.kyc_status,'')) in ('verified','approved')
      and public.merchant_can_sell_rx(m.id)
    limit 1;
  else
    select m.id into v_merchant_id
    from public.merchants m
    left join lateral (
      select count(*)::bigint as completed_sales
      from public.orders o
      where o.merchant_id = m.id
        and lower(coalesce(o.status,'')) in ('delivered','completed')
    ) s on true
    left join lateral (
      select avg(pr.rating)::numeric as avg_rating, count(*)::bigint as review_count
      from public.product_reviews pr
      join public.medicines med on med.id = pr.medicine_id
      where med.merchant_id = m.id
        and coalesce(pr.reported,false) = false
    ) r on true
    where lower(coalesce(m.status,'')) in ('active','approved')
      and lower(coalesce(m.kyc_status,'')) in ('verified','approved')
      and public.merchant_can_sell_rx(m.id)
      and not (coalesce(v_request.assignment_history,'[]'::jsonb) @> jsonb_build_array(jsonb_build_object('merchant_id',m.id)))
    order by coalesce(s.completed_sales,0) desc,
             coalesce(r.avg_rating,0) desc,
             coalesce(r.review_count,0) desc,
             m.id
    limit 1;
  end if;

  if v_merchant_id is null then
    update public.prescription_orders
       set assigned_merchant_id = null,
           assignment_expires_at = null,
           status = case when request_mode = 'shop_only' then 'shop_unavailable' else 'awaiting_admin' end
     where id = p_request_id;
    return null;
  end if;

  update public.prescription_orders
     set assigned_merchant_id = v_merchant_id,
         assignment_expires_at = now() + interval '5 minutes',
         last_assignment_at = now(),
         assignment_attempt = coalesce(assignment_attempt,0) + 1,
         status = 'pending',
         assignment_history = coalesce(assignment_history,'[]'::jsonb)
           || jsonb_build_array(jsonb_build_object(
                'merchant_id',v_merchant_id,
                'assigned_at',now(),
                'expires_at',now() + interval '5 minutes'
              ))
   where id = p_request_id;

  insert into public.merchant_notifications
    (merchant_id,title,message,type,category,reference_id,reference_type,related_prescription_id,action_url)
  values
    (v_merchant_id,
     'New prescription request',
     'A customer prescription is assigned to your pharmacy. Accept within 5 minutes.',
     'order','prescription',p_request_id,'prescription',p_request_id,'marchent.html#prescription')
  on conflict do nothing;

  return v_merchant_id;
end;
$$;

-- Automatically place newly uploaded prescriptions into the merchant queue.
-- A shop-specific request must provide requested_shop_id before insert.
create or replace function public.mf_on_prescription_order_created()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if new.request_mode = 'shop_only' and new.requested_shop_id is null then
    raise exception 'A shop must be selected for a shop-only prescription request';
  end if;
  perform public.mf_assign_next_prescription_merchant(new.id);
  return new;
end;
$$;

drop trigger if exists mf_prescription_order_queue_insert on public.prescription_orders;
create trigger mf_prescription_order_queue_insert
after insert on public.prescription_orders
for each row execute function public.mf_on_prescription_order_created();

-- Only the currently assigned merchant may accept; a conditional update makes
-- simultaneous acceptance attempts race-safe.
create or replace function public.mf_accept_prescription_order(p_request_id uuid)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_accepted_count integer := 0;
begin
  update public.prescription_orders p
     set status = 'accepted',
         accepted_by = p.assigned_merchant_id,
         accepted_at = now(),
         assignment_expires_at = null
   where p.id = p_request_id
     and p.assigned_merchant_id in (select public.my_merchant_ids())
     and p.status = 'pending'
     and p.assignment_expires_at > now();

  get diagnostics v_accepted_count = row_count;
  return v_accepted_count = 1;
end;
$$;

-- Merchant-facing SELECT is restricted to the assigned/accepted merchant.
drop policy if exists rx_orders_select_staff on public.prescription_orders;
create policy rx_orders_select_staff
on public.prescription_orders
for select
to authenticated
using (
  public.admin_can('bookings.read')
  or accepted_by in (select public.my_merchant_ids())
  or assigned_merchant_id in (select public.my_merchant_ids())
);

-- A merchant rejection releases the request immediately to the next pharmacy.
create or replace function public.mf_reject_prescription_order(p_request_id uuid)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_mode text;
  v_merchant_id bigint;
  v_changed integer := 0;
begin
  select request_mode, assigned_merchant_id
    into v_mode, v_merchant_id
  from public.prescription_orders
  where id = p_request_id
  for update;

  if v_merchant_id is null or not (v_merchant_id in (select public.my_merchant_ids())) then
    return false;
  end if;

  update public.prescription_orders
     set assignment_history = coalesce(assignment_history,'[]'::jsonb)
           || jsonb_build_array(jsonb_build_object('merchant_id',assigned_merchant_id,'rejected_at',now())),
         assigned_merchant_id = null,
         assignment_expires_at = null,
         status = case when request_mode = 'shop_only' then 'shop_unavailable' else 'queued' end
   where id = p_request_id
     and status = 'pending'
     and assigned_merchant_id = v_merchant_id;

  get diagnostics v_changed = row_count;
  if v_changed <> 1 then return false; end if;

  if v_mode = 'marketplace' then
    perform public.mf_assign_next_prescription_merchant(p_request_id);
  end if;
  return true;
end;
$$;

revoke all on function public.mf_reject_prescription_order(uuid) from public, anon;
grant execute on function public.mf_reject_prescription_order(uuid) to authenticated;

-- The queue worker expires an unanswered assignment and advances only
-- marketplace requests. Shop-only requests become expired, never re-routed.
create or replace function public.mf_process_prescription_queue()
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_row record;
  v_count integer := 0;
begin
  for v_row in
    select id, request_mode
    from public.prescription_orders
    where status = 'pending'
      and assignment_expires_at is not null
      and assignment_expires_at <= now()
    order by assignment_expires_at
    for update skip locked
    limit 100
  loop
    update public.prescription_orders
       set assignment_history = coalesce(assignment_history,'[]'::jsonb)
             || jsonb_build_array(jsonb_build_object(
                  'merchant_id',assigned_merchant_id,
                  'expired_at',now()
                )),
           assigned_merchant_id = null,
           assignment_expires_at = null
     where id = v_row.id;

    if v_row.request_mode = 'shop_only' then
      update public.prescription_orders set status = 'shop_unavailable' where id = v_row.id;
    else
      update public.prescription_orders set status = 'queued' where id = v_row.id;
      perform public.mf_assign_next_prescription_merchant(v_row.id);
    end if;
    v_count := v_count + 1;
  end loop;
  return v_count;
end;
$$;

revoke all on function public.mf_assign_next_prescription_merchant(uuid) from public, anon, authenticated;
revoke all on function public.mf_process_prescription_queue() from public, anon, authenticated;
revoke all on function public.mf_on_prescription_order_created() from public, anon, authenticated;
revoke all on function public.mf_accept_prescription_order(uuid) from public, anon;
grant execute on function public.mf_accept_prescription_order(uuid) to authenticated;

-- Schedule the queue worker only when pg_cron is already installed.
do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    if not exists (select 1 from cron.job where jobname = 'medifinder-prescription-queue') then
      perform cron.schedule(
        'medifinder-prescription-queue',
        '* * * * *',
        'select public.mf_process_prescription_queue();'
      );
    end if;
  end if;
exception when undefined_table or undefined_function then
  null;
end $$;
