
-- Server-side order confirmation email dispatch and secure online-order refund requests.
-- The existing FamGateway payment verification remains the source of truth.

create table if not exists public.order_email_outbox (
  order_id text primary key,
  status text not null default 'pending'
    check (status in ('pending','sending','sent','failed')),
  attempt_count integer not null default 0 check (attempt_count >= 0),
  last_attempt_at timestamptz,
  next_attempt_at timestamptz not null default now(),
  sent_at timestamptz,
  last_error text,
  created_at timestamptz not null default now()
);

alter table public.order_email_outbox enable row level security;
revoke all on public.order_email_outbox from anon, authenticated;

-- Internal request authentication for the database-triggered Edge Function call.
insert into public.internal_secrets(key, value)
select 'order_email_cron', encode(extensions.gen_random_bytes(32), 'hex')
where not exists (
  select 1 from public.internal_secrets where key = 'order_email_cron'
);

create or replace function public.dispatch_order_email_outbox()
returns void
language plpgsql
security definer
set search_path to public, net, pg_temp
as $function$
declare
  v_secret text;
  v_item record;
  v_anon_jwt constant text := 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InJucGJnbGlua3BzaWtlc3pjamNsIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODAxOTY2OTgsImV4cCI6MjA5NTc3MjY5OH0.CDURiLPYsss6gV5vlUYj_yp8MDRvK9qYPcxdPZuJ-WI';
begin
  select value into v_secret
  from public.internal_secrets
  where key = 'order_email_cron';

  if coalesce(v_secret, '') = '' then
    return;
  end if;

  for v_item in
    select order_id
    from public.order_email_outbox
    where attempt_count < 8
      and (
        (status in ('pending','failed') and next_attempt_at <= now())
        or (status = 'sending' and coalesce(last_attempt_at, created_at) < now() - interval '5 minutes')
      )
    order by created_at
    for update skip locked
    limit 20
  loop
    update public.order_email_outbox
    set status = 'sending',
        attempt_count = attempt_count + 1,
        last_attempt_at = now(),
        next_attempt_at = now() + interval '2 minutes',
        last_error = null
    where order_id = v_item.order_id;

    begin
      perform net.http_post(
        url := 'https://rnpbglinkpsikeszcjcl.supabase.co/functions/v1/send-order-email',
        headers := jsonb_build_object(
          'Content-Type', 'application/json',
          'Authorization', 'Bearer ' || v_anon_jwt,
          'apikey', v_anon_jwt,
          'x-order-email-secret', v_secret
        ),
        body := jsonb_build_object('order_id', v_item.order_id),
        timeout_milliseconds := 10000
      );
    exception when others then
      update public.order_email_outbox
      set status = 'failed',
          last_error = left(sqlerrm, 2000),
          next_attempt_at = now() + interval '2 minutes'
      where order_id = v_item.order_id;
    end;
  end loop;

  update public.order_email_outbox
  set status = 'failed',
      last_error = coalesce(last_error, 'Maximum automatic email retry attempts reached')
  where attempt_count >= 8
    and status in ('pending','failed');
end;
$function$;

revoke all on function public.dispatch_order_email_outbox() from public, anon, authenticated;

create or replace function public.queue_order_confirmation_email()
returns trigger
language plpgsql
security definer
set search_path to public, pg_temp
as $function$
begin
  if coalesce(new.order_id, '') = '' then
    return new;
  end if;

  insert into public.order_email_outbox(order_id)
  values (new.order_id)
  on conflict (order_id) do nothing;

  -- Email delivery must never make an otherwise valid order insert fail.
  begin
    perform public.dispatch_order_email_outbox();
  exception when others then
    update public.order_email_outbox
    set last_error = left(sqlerrm, 2000),
        next_attempt_at = now() + interval '1 minute'
    where order_id = new.order_id;
  end;

  return new;
end;
$function$;

revoke all on function public.queue_order_confirmation_email() from public, anon, authenticated;

drop trigger if exists trg_queue_order_confirmation_email on public.orders;
create trigger trg_queue_order_confirmation_email
after insert on public.orders
for each row execute function public.queue_order_confirmation_email();

do $cron$
declare
  v_job record;
begin
  for v_job in select jobid from cron.job where jobname = 'medifinder-order-email-outbox'
  loop
    perform cron.unschedule(v_job.jobid);
  end loop;
  perform cron.schedule(
    'medifinder-order-email-outbox',
    '* * * * *',
    'select public.dispatch_order_email_outbox();'
  );
end;
$cron$;

-- Admin-only refund ledger. No customer or merchant can create or edit refund amounts.
create table if not exists public.order_refund_requests (
  id uuid primary key default gen_random_uuid(),
  order_id text not null unique,
  order_uuid uuid,
  customer_id uuid,
  customer_name text,
  customer_email text,
  paid_amount numeric(12,2) not null check (paid_amount > 0),
  refund_amount numeric(12,2) not null check (refund_amount > 0),
  currency text not null default 'INR' check (currency = 'INR'),
  payment_method text not null,
  gateway_draft_id text,
  gateway_order_id text,
  gateway_payment_reference text,
  amount_source text not null,
  status text not null default 'pending_admin_review'
    check (status in ('pending_admin_review','needs_manual_review','approved','refund_processing','refunded','rejected')),
  cancellation_reason text,
  admin_note text,
  refund_reference text,
  reviewed_by uuid,
  reviewed_at timestamptz,
  processed_by uuid,
  processed_at timestamptz,
  refunded_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists order_refund_requests_status_created_idx
  on public.order_refund_requests(status, created_at desc);

alter table public.order_refund_requests enable row level security;
revoke all on public.order_refund_requests from anon;
grant select, update on public.order_refund_requests to authenticated;

drop policy if exists order_refund_requests_admin_select on public.order_refund_requests;
create policy order_refund_requests_admin_select
on public.order_refund_requests
for select to authenticated
using ((select public.is_admin()));

drop policy if exists order_refund_requests_admin_update on public.order_refund_requests;
create policy order_refund_requests_admin_update
on public.order_refund_requests
for update to authenticated
using ((select public.is_admin()))
with check ((select public.is_admin()));

create or replace function public.guard_order_refund_request_update()
returns trigger
language plpgsql
set search_path to public, pg_temp
as $function$
begin
  if not (select public.is_admin()) then
    raise exception 'Admin access required';
  end if;

  if new.order_id is distinct from old.order_id
     or new.order_uuid is distinct from old.order_uuid
     or new.customer_id is distinct from old.customer_id
     or new.customer_email is distinct from old.customer_email
     or new.paid_amount is distinct from old.paid_amount
     or new.refund_amount is distinct from old.refund_amount
     or new.payment_method is distinct from old.payment_method
     or new.gateway_draft_id is distinct from old.gateway_draft_id
     or new.gateway_order_id is distinct from old.gateway_order_id
     or new.gateway_payment_reference is distinct from old.gateway_payment_reference
     or new.amount_source is distinct from old.amount_source then
    raise exception 'Refund financial details are immutable';
  end if;

  if new.status is distinct from old.status then
    if (old.status = 'pending_admin_review' and new.status not in ('approved','rejected','needs_manual_review'))
       or (old.status = 'needs_manual_review' and new.status not in ('approved','rejected'))
       or (old.status = 'approved' and new.status not in ('refund_processing','rejected'))
       or (old.status = 'refund_processing' and new.status not in ('refunded','needs_manual_review'))
       or old.status in ('refunded','rejected') then
      raise exception 'Invalid refund status transition: % -> %', old.status, new.status;
    end if;

    if new.status = 'refunded' then
      if coalesce(trim(new.refund_reference), '') = '' then
        raise exception 'A bank/UPI refund transaction reference is required before marking refunded';
      end if;
      new.refunded_at := now();
      new.processed_by := auth.uid();
      new.processed_at := now();
    elsif new.status in ('approved','rejected','needs_manual_review') then
      new.reviewed_by := auth.uid();
      new.reviewed_at := now();
    elsif new.status = 'refund_processing' then
      new.processed_by := auth.uid();
      new.processed_at := now();
    end if;
  end if;

  new.updated_at := now();
  return new;
end;
$function$;

drop trigger if exists trg_guard_order_refund_request_update on public.order_refund_requests;
create trigger trg_guard_order_refund_request_update
before update on public.order_refund_requests
for each row execute function public.guard_order_refund_request_update();

create or replace function public.create_online_order_refund_request()
returns trigger
language plpgsql
security definer
set search_path to public, pg_temp
as $function$
declare
  v_method text;
  v_gateway_draft_id text;
  v_gateway_amount numeric;
  v_gateway_order_id text;
  v_gateway_reference text;
  v_paid_amount numeric;
  v_amount_source text;
  v_customer_id uuid;
  v_customer_email text;
  v_customer_name text;
  v_status text;
  v_request_id uuid;
  v_admin record;
begin
  if lower(coalesce(new.status,'')) not in ('cancelled','canceled')
     or lower(coalesce(old.status,'')) in ('cancelled','canceled') then
    return new;
  end if;

  v_method := lower(coalesce(nullif(trim(new.payment_mode),''), nullif(trim(new.payment_method),''), ''));
  if v_method in ('cod','cash','cash on delivery','cash_on_delivery') then
    return new;
  end if;

  if lower(coalesce(new.payment_status,'')) <> 'paid'
     or lower(coalesce(new.payment_verification_status,'')) <> 'verified' then
    return new;
  end if;

  if lower(coalesce(new.payment_status,'')) = 'refunded' then
    return new;
  end if;

  select g.id, coalesce(g.gateway_amount, g.amount), g.gateway_order_id, g.utr
  into v_gateway_draft_id, v_gateway_amount, v_gateway_order_id, v_gateway_reference
  from public.gateway_payment_drafts g
  where g.order_id = new.order_id
    and lower(coalesce(g.status,'')) in ('finalized','verified')
  order by g.created_at desc
  limit 1;

  if v_gateway_amount is not null and v_gateway_amount > 0 then
    v_paid_amount := round(v_gateway_amount, 2);
    v_amount_source := 'verified_gateway_payment_draft';
  else
    v_paid_amount := round(coalesce(new.final_amount, new.total_amount, new.total, 0), 2);
    v_amount_source := 'order_total_requires_admin_gateway_review';
  end if;

  if coalesce(v_paid_amount,0) <= 0 then
    return new;
  end if;

  v_customer_id := new.customer_id;
  if v_customer_id is null and coalesce(new.user_id,'') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    v_customer_id := new.user_id::uuid;
  end if;

  v_customer_email := coalesce(nullif(new.customer_email,''), nullif(new.user_email,''));
  v_customer_name := coalesce(nullif(new.customer_name,''), nullif(new.user_name,''), 'Customer');

  if v_customer_email is null and v_customer_id is not null then
    select p.email, coalesce(nullif(p.full_name,''), v_customer_name)
    into v_customer_email, v_customer_name
    from public.profiles p
    where p.id = v_customer_id::text
    limit 1;
  end if;

  v_status := case
    when v_amount_source = 'verified_gateway_payment_draft' then 'pending_admin_review'
    else 'needs_manual_review'
  end;

  insert into public.order_refund_requests (
    order_id, order_uuid, customer_id, customer_name, customer_email,
    paid_amount, refund_amount, payment_method, gateway_draft_id,
    gateway_order_id, gateway_payment_reference, amount_source, status,
    cancellation_reason
  )
  values (
    new.order_id, new.id, v_customer_id, v_customer_name, v_customer_email,
    v_paid_amount, v_paid_amount, coalesce(nullif(new.payment_mode,''), nullif(new.payment_method,''), 'Online'),
    v_gateway_draft_id, v_gateway_order_id,
    coalesce(nullif(v_gateway_reference,''), nullif(new.payment_utr,''), nullif(new.razorpay_payment_id,'')),
    v_amount_source, v_status, new.cancellation_reason
  )
  on conflict (order_id) do nothing
  returning id into v_request_id;

  if v_request_id is null then
    return new;
  end if;

  insert into public.notifications(user_id,type,title,message,order_id,is_read,deep_link)
  select
    a.auth_user_id,
    'refund',
    'Online refund request',
    'Order ' || new.order_id || ' was cancelled. Customer refund due: ₹' ||
      to_char(v_paid_amount, 'FM999999990.00') ||
      case when v_status = 'needs_manual_review' then '. Gateway capture needs manual verification.' else '. Review and process the refund.' end,
    new.order_id,
    false,
    '/admin.html?tab=refunds&request_id=' || v_request_id::text
  from public.admins a
  where a.status = 'active'
    and a.auth_user_id is not null
  on conflict do nothing;

  return new;
end;
$function$;

revoke all on function public.create_online_order_refund_request() from public, anon, authenticated;

drop trigger if exists trg_create_online_order_refund_request on public.orders;
create trigger trg_create_online_order_refund_request
after update of status on public.orders
for each row execute function public.create_online_order_refund_request();

create unique index if not exists notifications_one_refund_request_per_admin
  on public.notifications(user_id, order_id)
  where user_id is not null
    and order_id is not null
    and type = 'refund'
    and title = 'Online refund request';
