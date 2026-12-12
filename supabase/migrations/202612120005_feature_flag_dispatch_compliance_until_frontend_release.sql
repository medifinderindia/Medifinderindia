-- Applied to MediFinder India Supabase project rnpbglinkpsikeszcjcl on 2026-12-12.
-- Keep the existing production Merchant portal operational while the frontend PR is awaiting Vercel build capacity.
-- Invoice and label enforcement are enabled only after the new Merchant UI has been deployed and verified.
create table if not exists public.dispatch_compliance_settings (
 id boolean primary key default true check(id=true),
 invoice_gate_enabled boolean not null default false,
 label_compliance_enabled boolean not null default false,
 updated_at timestamptz not null default now()
);
insert into public.dispatch_compliance_settings(id,invoice_gate_enabled,label_compliance_enabled)
values(true,false,false) on conflict(id) do nothing;
alter table public.dispatch_compliance_settings enable row level security;
revoke all on public.dispatch_compliance_settings from public,anon,authenticated;
grant select,update on public.dispatch_compliance_settings to service_role;

create or replace function public.guard_merchant_dispatch_compliance()
returns trigger language plpgsql set search_path='public','pg_temp'
as $$
declare owner_is_merchant boolean; rpc_allowed boolean; invoice_gate boolean:=false;
begin
 rpc_allowed:=current_setting('mf.dispatch_compliance_rpc',true)='on';
 select coalesce(invoice_gate_enabled,false) into invoice_gate from public.dispatch_compliance_settings where id=true;
 if auth.uid() is not null then
  select exists(select 1 from public.merchants m where m.id=old.merchant_id and (m.auth_user_id=auth.uid() or m.user_id=auth.uid())) into owner_is_merchant;
  if owner_is_merchant then
   if new.status='delivered' and old.status is distinct from new.status then
    raise exception 'Only the assigned Delivery Partner or verified courier webhook can mark an order delivered';
   end if;
   if invoice_gate and new.status in('dispatching','shipped') and old.status is distinct from new.status and new.invoice_verified_at is null then
    raise exception 'Dispatch blocked: download and e-verify the order invoice first';
   end if;
   if not rpc_allowed and (new.invoice_verified_at is distinct from old.invoice_verified_at or new.invoice_downloaded_at is distinct from old.invoice_downloaded_at or new.invoice_verified_by is distinct from old.invoice_verified_by or new.label_downloaded_at is distinct from old.label_downloaded_at or new.label_reminder_at is distinct from old.label_reminder_at or new.label_print_confirmed_at is distinct from old.label_print_confirmed_at or new.label_print_confirmed_by is distinct from old.label_print_confirmed_by) then
    raise exception 'Use the secure invoice / shipping-label confirmation action';
   end if;
  end if;
 end if;
 return new;
end $$;

create or replace function public.emit_dispatch_compliance_alerts()
returns integer language plpgsql security definer set search_path='public','pg_temp'
as $$
declare n integer; enabled boolean:=false;
begin
 select coalesce(label_compliance_enabled,false) into enabled from public.dispatch_compliance_settings where id=true;
 if not enabled then return 0; end if;
 insert into public.dispatch_compliance_alerts(order_id,merchant_id,shop_name,alert_type,message)
 select o.order_id,o.merchant_id,coalesce(m.shop_name,m.merchant_name,'Merchant'),'label_not_printed',
 'Shipping label was downloaded / made available, but merchant has not confirmed print and packet attachment within 2 minutes.'
 from public.orders o join public.merchants m on m.id=o.merchant_id
 where o.courier_provider is not null and o.courier_tracking is not null and o.label_reminder_at is not null
 and o.label_reminder_at<=now() and o.label_print_confirmed_at is null
 on conflict(order_id,alert_type) do nothing;
 get diagnostics n=row_count; return n;
end $$;

create or replace function public.courier_record_label_download(p_order_id text)
returns void language plpgsql security definer set search_path='public','pg_temp'
as $$
declare enabled boolean:=false;
begin
 if coalesce(auth.role(),'')<>'service_role' then raise exception 'Service role only'; end if;
 select coalesce(label_compliance_enabled,false) into enabled from public.dispatch_compliance_settings where id=true;
 update public.orders set label_downloaded_at=now(),
  label_reminder_at=case when enabled then now()+interval '2 minutes' else null end
 where order_id=p_order_id and courier_provider is not null and courier_tracking is not null;
 if not found then raise exception 'Courier shipment not found'; end if;
end $$;
