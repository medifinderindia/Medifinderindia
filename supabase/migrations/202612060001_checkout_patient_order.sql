-- Persist the selected checkout patient on the finalized online order.
alter table public.orders
  add column if not exists patient_id text,
  add column if not exists patient_name text;

create or replace function mf_private.attach_gateway_patient_to_order()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_draft public.gateway_payment_drafts%rowtype;
  v_patient_id text;
  v_patient_name text;
begin
  if coalesce(new.payment_mode,'') not in ('UPI','UPI_QR')
     and coalesce(new.payment_method,'') not in ('UPI','UPI_QR') then
    return new;
  end if;

  select * into v_draft
  from public.gateway_payment_drafts d
  where d.order_id = new.order_id
    and d.user_id::text = new.user_id
    and d.status = 'verified'
  order by d.created_at desc
  limit 1;

  if not found then
    return new;
  end if;

  v_patient_id := nullif(btrim(v_draft.checkout_payload->'patient'->>'id'),'');
  if v_patient_id is null then
    return new;
  end if;

  select p.name into v_patient_name
  from public.patients p
  where p.id = v_patient_id
    and p.user_id = v_draft.user_id::text
  limit 1;

  if not found then
    raise exception 'Selected checkout patient is not owned by the order account.';
  end if;

  new.patient_id := v_patient_id;
  new.patient_name := v_patient_name;
  return new;
end;
$$;

drop trigger if exists trg_attach_gateway_patient_to_order on public.orders;
create trigger trg_attach_gateway_patient_to_order
before insert on public.orders
for each row execute function mf_private.attach_gateway_patient_to_order();

revoke all on function mf_private.attach_gateway_patient_to_order() from public, anon, authenticated;
