-- Require merchant e-verification before an order can enter dispatch.
-- The merchant-owned sign_invoice RPC is the only path that stamps invoice_verified_at.
create or replace function public.sign_invoice(p_type text, p_ref text, p_mode text, p_signature text default null)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  t text := lower(coalesce(p_type,'order'));
  ow record;
begin
  if auth.uid() is null then raise exception 'Please log in first'; end if;
  if t not in ('order','nurse','ambulance') then raise exception 'This document type cannot be signed'; end if;
  select * into ow from public._invoice_owner(t, p_ref);
  if ow.doc_ref is null then raise exception 'Document not found'; end if;
  if not coalesce(ow.is_owner,false) then raise exception 'Only the merchant / nurse / ambulance partner of this document can verify or sign it'; end if;
  if coalesce(ow.cancelled,false) then raise exception 'A cancelled document cannot be signed'; end if;
  if p_mode = 'clear' then
    delete from public.invoice_signoffs where doc_type = t and doc_ref = ow.doc_ref;
    if t = 'order' then
      update public.orders set invoice_verified_at = null where id = ow.doc_ref::uuid;
    end if;
    return jsonb_build_object('ok', true, 'cleared', true);
  end if;
  if p_mode not in ('verified','signature') then raise exception 'Invalid mode'; end if;
  if p_mode = 'signature' and (p_signature is null or p_signature !~ '^data:image/png;base64,' or length(p_signature) > 200000) then
    raise exception 'Invalid signature image';
  end if;
  insert into public.invoice_signoffs(doc_type, doc_ref, mode, signature_data, signer_name, signer_role, signed_by, signed_at)
  values (t, ow.doc_ref, p_mode, case when p_mode='signature' then p_signature else null end, ow.signer_name, ow.signer_role, auth.uid(), now())
  on conflict (doc_type, doc_ref) do update
    set mode = excluded.mode, signature_data = excluded.signature_data,
        signer_name = excluded.signer_name, signer_role = excluded.signer_role,
        signed_by = excluded.signed_by, signed_at = now();
  if t = 'order' then
    update public.orders set invoice_verified_at = now() where id = ow.doc_ref::uuid;
  end if;
  return jsonb_build_object('ok', true);
end
$function$;

create or replace function public.guard_order_dispatch_invoice()
returns trigger
language plpgsql
set search_path to 'public'
as $function$
begin
  if old.status = 'accepted'
     and new.status in ('dispatching','shipped')
     and new.invoice_verified_at is null then
    raise exception 'Dispatch blocked: merchant invoice e-verification is required first';
  end if;
  return new;
end
$function$;

drop trigger if exists trg_guard_order_dispatch_invoice on public.orders;
create trigger trg_guard_order_dispatch_invoice
before update of status on public.orders
for each row execute function public.guard_order_dispatch_invoice();
