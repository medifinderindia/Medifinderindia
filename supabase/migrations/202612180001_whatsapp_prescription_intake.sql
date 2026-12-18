-- WhatsApp-origin prescription intake for merchant portal.
-- Customer sends the prescription in WhatsApp; the pharmacy records it in the portal.
-- The request then follows the same acceptance, inventory, order and dispatch flow.

alter table public.prescription_orders
  add column if not exists source_channel text not null default 'website';

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'prescription_orders_source_channel_check'
      and conrelid = 'public.prescription_orders'::regclass
  ) then
    alter table public.prescription_orders
      add constraint prescription_orders_source_channel_check
      check (source_channel in ('website','whatsapp','support','admin'));
  end if;
end $$;

-- A pharmacy can view a private prescription file only when it is the currently
-- assigned or accepted pharmacy for the corresponding request.
drop policy if exists customer_prescriptions_assigned_merchant_read on storage.objects;
create policy customer_prescriptions_assigned_merchant_read
on storage.objects
for select
to authenticated
using (
  bucket_id = 'customer-prescriptions'
  and exists (
    select 1
    from public.prescription_orders po
    join public.merchants m
      on m.id = po.assigned_merchant_id
      or m.id = po.accepted_by
    where po.prescription_url = objects.name
      and (
        m.auth_user_id = (select auth.uid())
        or lower(coalesce(m.email,'')) = lower(coalesce((select auth.email()),''))
      )
  )
);

create or replace function public.mf_create_whatsapp_prescription_request(
  p_customer_name text,
  p_customer_phone text,
  p_customer_address text,
  p_prescription_path text,
  p_requested_medicines jsonb default '[]'::jsonb
)
returns uuid
language plpgsql
security definer
set search_path = public, storage, pg_temp
as $function$
declare
  v_merchant_id bigint;
  v_request_id uuid;
  v_phone text;
begin
  if auth.uid() is null then
    raise exception 'Please sign in to the merchant portal.';
  end if;

  select m.id
    into v_merchant_id
  from public.merchants m
  where (
      m.auth_user_id = auth.uid()
      or lower(coalesce(m.email,'')) = lower(coalesce(auth.email(),''))
    )
    and lower(coalesce(m.status,'')) in ('active','approved')
    and lower(coalesce(m.kyc_status,'')) in ('verified','approved')
    and public.merchant_can_sell_rx(m.id)
  order by m.id
  limit 1;

  if v_merchant_id is null then
    raise exception 'Only an active, verified pharmacy with a valid Drug Licence can create WhatsApp prescription requests.';
  end if;

  if nullif(trim(coalesce(p_customer_name,'')),'') is null then
    raise exception 'Customer name is required.';
  end if;

  v_phone := regexp_replace(coalesce(p_customer_phone,''),'[^0-9]','','g');
  if length(v_phone) < 10 or length(v_phone) > 15 then
    raise exception 'Enter a valid customer phone number.';
  end if;

  if nullif(trim(coalesce(p_customer_address,'')),'') is null then
    raise exception 'Customer delivery address is required.';
  end if;

  if nullif(trim(coalesce(p_prescription_path,'')),'') is null
     or split_part(p_prescription_path,'/',1) <> auth.uid()::text
     or split_part(p_prescription_path,'/',2) <> 'whatsapp' then
    raise exception 'Invalid WhatsApp prescription file path.';
  end if;

  if not exists (
    select 1 from storage.objects o
    where o.bucket_id = 'customer-prescriptions'
      and o.name = p_prescription_path
  ) then
    raise exception 'Prescription file was not uploaded successfully.';
  end if;

  if jsonb_typeof(coalesce(p_requested_medicines,'[]'::jsonb)) <> 'array' then
    raise exception 'Requested medicines must be a list.';
  end if;

  insert into public.prescription_orders (
    user_id, user_name, user_phone, user_address,
    prescription_url, medicines, status, request_mode,
    requested_shop_id, source_channel
  )
  values (
    null, trim(p_customer_name), v_phone, trim(p_customer_address),
    p_prescription_path, coalesce(p_requested_medicines,'[]'::jsonb),
    'pending', 'shop_only', v_merchant_id, 'whatsapp'
  )
  returning id into v_request_id;

  -- Existing AFTER INSERT queue trigger assigns this request only to this shop
  -- and creates its merchant notification with the standard 5-minute window.
  return v_request_id;
end;
$function$;

revoke all on function public.mf_create_whatsapp_prescription_request(text,text,text,text,jsonb) from public, anon;
grant execute on function public.mf_create_whatsapp_prescription_request(text,text,text,text,jsonb) to authenticated;
