-- Applied to MediFinder India Supabase project rnpbglinkpsikeszcjcl on 2026-12-12.
-- Post-verification KYC correction tickets, immutable audit trail, invoice dispatch gate,
-- courier-label print confirmation and server-scheduled Admin compliance alerts.

begin;
alter table public.orders
  add column if not exists invoice_downloaded_at timestamptz,
  add column if not exists invoice_verified_at timestamptz,
  add column if not exists invoice_verified_by uuid references auth.users(id),
  add column if not exists label_downloaded_at timestamptz,
  add column if not exists label_reminder_at timestamptz,
  add column if not exists label_print_confirmed_at timestamptz,
  add column if not exists label_print_confirmed_by uuid references auth.users(id);

create table if not exists public.merchant_kyc_correction_tickets (
 id uuid primary key default gen_random_uuid(),
 merchant_id bigint not null references public.merchants(id) on delete cascade,
 field_key text not null, field_label text not null, old_value text, requested_value text,
 document_url text, reason text not null check(length(btrim(reason))>=5),
 status text not null default 'pending' check(status in('pending','approved','rejected')),
 admin_note text, created_at timestamptz not null default now(),
 reviewed_at timestamptz, reviewed_by uuid references auth.users(id)
);
create index if not exists merchant_kyc_correction_tickets_status_created_idx on public.merchant_kyc_correction_tickets(status,created_at desc);
create index if not exists merchant_kyc_correction_tickets_merchant_idx on public.merchant_kyc_correction_tickets(merchant_id,created_at desc);

create table if not exists public.merchant_kyc_audit_log (
 id uuid primary key default gen_random_uuid(),
 merchant_id bigint not null references public.merchants(id) on delete cascade,
 field_key text not null, old_value text, new_value text, reason text not null,
 changed_by uuid references auth.users(id), changed_by_admin boolean not null default false,
 source_ticket_id uuid references public.merchant_kyc_correction_tickets(id), created_at timestamptz not null default now()
);
create index if not exists merchant_kyc_audit_log_merchant_created_idx on public.merchant_kyc_audit_log(merchant_id,created_at desc);

create table if not exists public.dispatch_compliance_alerts (
 id uuid primary key default gen_random_uuid(), order_id text not null,
 merchant_id bigint not null references public.merchants(id) on delete cascade,
 shop_name text not null default '',
 alert_type text not null check(alert_type in('invoice_not_verified','label_not_printed')),
 message text not null, status text not null default 'open' check(status in('open','resolved')),
 created_at timestamptz not null default now(), resolved_at timestamptz,
 unique(order_id,alert_type)
);
create index if not exists dispatch_compliance_alerts_status_created_idx on public.dispatch_compliance_alerts(status,created_at desc);

alter table public.merchant_kyc_correction_tickets enable row level security;
alter table public.merchant_kyc_audit_log enable row level security;
alter table public.dispatch_compliance_alerts enable row level security;
drop policy if exists merchant_kyc_correction_tickets_select_scoped on public.merchant_kyc_correction_tickets;
create policy merchant_kyc_correction_tickets_select_scoped on public.merchant_kyc_correction_tickets for select to authenticated
using(public.is_admin() or exists(select 1 from public.merchants m where m.id=merchant_id and (m.auth_user_id=auth.uid() or m.user_id=auth.uid())));
drop policy if exists merchant_kyc_audit_log_select_scoped on public.merchant_kyc_audit_log;
create policy merchant_kyc_audit_log_select_scoped on public.merchant_kyc_audit_log for select to authenticated
using(public.is_admin() or exists(select 1 from public.merchants m where m.id=merchant_id and (m.auth_user_id=auth.uid() or m.user_id=auth.uid())));
drop policy if exists dispatch_compliance_alerts_admin_select on public.dispatch_compliance_alerts;
create policy dispatch_compliance_alerts_admin_select on public.dispatch_compliance_alerts for select to authenticated using(public.is_admin());
grant select on public.merchant_kyc_correction_tickets,public.merchant_kyc_audit_log,public.dispatch_compliance_alerts to authenticated;
grant all on public.merchant_kyc_correction_tickets,public.merchant_kyc_audit_log,public.dispatch_compliance_alerts to service_role;

create or replace function public.merchant_submit_kyc_correction(p_field_key text,p_requested_value text,p_document_url text,p_reason text)
returns uuid language plpgsql security definer set search_path='public','pg_temp' as $$
declare m public.merchants%rowtype; v_old text; v_ticket uuid; v_label text;
begin
 if auth.uid() is null then raise exception 'Sign in required'; end if;
 select * into m from public.merchants where auth_user_id=auth.uid() or user_id=auth.uid() order by id limit 1 for update;
 if not found then raise exception 'Merchant profile not found'; end if;
 if lower(coalesce(m.kyc_status,'')) not in('verified','approved') then raise exception 'Correction tickets are available after KYC verification'; end if;
 if length(btrim(coalesce(p_reason,'')))<5 then raise exception 'Please explain why this KYC correction is needed'; end if;
 if p_field_key not in('shop_name','owner_name','phone','email','address','city','district','state','pincode','latitude','longitude','business_category','about_shop','business_proof_type','business_proof_img','license_id','license_expiry','license_img','id_proof_type','id_proof_number','id_proof_img','bank_account_holder','bank_no','ifsc_code','upi_id','bank_image','gstin','gst_img','trade_license_no','trade_license_img','fssai_no','fssai_expiry','fssai_img','pharmacist_reg_no','pharmacist_img','brand_info','invoice_img','extra_permit_no','extra_permit_img','signature_url') then raise exception 'This KYC field cannot be changed through a correction ticket'; end if;
 if coalesce(p_requested_value,'')='' and coalesce(p_document_url,'')='' then raise exception 'Enter the corrected value or upload the replacement document'; end if;
 if coalesce(p_document_url,'')<>'' and p_document_url !~ '^https://' then raise exception 'Document URL must be HTTPS'; end if;
 v_old:=to_jsonb(m)->>p_field_key; v_label:=initcap(replace(p_field_key,'_',' '));
 insert into public.merchant_kyc_correction_tickets(merchant_id,field_key,field_label,old_value,requested_value,document_url,reason)
 values(m.id,p_field_key,v_label,v_old,nullif(p_requested_value,''),nullif(p_document_url,''),btrim(p_reason)) returning id into v_ticket;
 insert into public.merchant_notifications(merchant_id,title,message,type,category,reference_type,action_url)
 values(m.id,'KYC correction submitted','Your correction request for '||v_label||' has been sent to MediFinder Admin for review.','info','kyc','kyc_correction','merchant.html');
 return v_ticket;
end $$;

create or replace function public.admin_update_merchant_kyc_field(p_merchant_id bigint,p_field_key text,p_new_value text,p_reason text)
returns void language plpgsql security definer set search_path='public','pg_temp' as $$
declare v_old text; v_admin uuid:=auth.uid();
begin
 if not public.is_admin() then raise exception 'Admin only'; end if;
 if length(btrim(coalesce(p_reason,'')))<5 then raise exception 'A correction reason is required'; end if;
 if p_field_key not in('shop_name','owner_name','phone','email','address','city','district','state','pincode','latitude','longitude','business_category','about_shop','business_proof_type','business_proof_img','license_id','license_expiry','license_img','id_proof_type','id_proof_number','id_proof_img','bank_account_holder','bank_no','ifsc_code','upi_id','bank_image','gstin','gst_img','trade_license_no','trade_license_img','fssai_no','fssai_expiry','fssai_img','pharmacist_reg_no','pharmacist_img','brand_info','invoice_img','extra_permit_no','extra_permit_img','signature_url') then raise exception 'This KYC field is not editable here'; end if;
 select to_jsonb(m)->>p_field_key into v_old from public.merchants m where id=p_merchant_id for update;
 if not found then raise exception 'Merchant not found'; end if;
 if p_field_key in('latitude','longitude') then execute format('update public.merchants set %I=nullif($1,'''')::numeric,updated_at=now() where id=$2',p_field_key) using p_new_value,p_merchant_id;
 elsif p_field_key in('license_expiry','fssai_expiry') then execute format('update public.merchants set %I=nullif($1,'''')::date,updated_at=now() where id=$2',p_field_key) using p_new_value,p_merchant_id;
 else execute format('update public.merchants set %I=$1,updated_at=now() where id=$2',p_field_key) using p_new_value,p_merchant_id; end if;
 insert into public.merchant_kyc_audit_log(merchant_id,field_key,old_value,new_value,reason,changed_by,changed_by_admin)
 values(p_merchant_id,p_field_key,v_old,p_new_value,btrim(p_reason),v_admin,true);
end $$;

create or replace function public.admin_review_merchant_kyc_correction(p_ticket_id uuid,p_decision text,p_admin_note text)
returns void language plpgsql security definer set search_path='public','pg_temp' as $$
declare t public.merchant_kyc_correction_tickets%rowtype; v_value text; v_admin uuid:=auth.uid();
begin
 if not public.is_admin() then raise exception 'Admin only'; end if;
 if p_decision not in('approved','rejected') then raise exception 'Decision must be approved or rejected'; end if;
 select * into t from public.merchant_kyc_correction_tickets where id=p_ticket_id for update;
 if not found then raise exception 'Correction ticket not found'; end if;
 if t.status<>'pending' then raise exception 'This ticket has already been reviewed'; end if;
 if p_decision='approved' then
  v_value:=coalesce(nullif(t.document_url,''),t.requested_value);
  if v_value is null then raise exception 'Ticket has no replacement value or document'; end if;
  if t.field_key in('latitude','longitude') then execute format('update public.merchants set %I=nullif($1,'''')::numeric,updated_at=now() where id=$2',t.field_key) using v_value,t.merchant_id;
  elsif t.field_key in('license_expiry','fssai_expiry') then execute format('update public.merchants set %I=nullif($1,'''')::date,updated_at=now() where id=$2',t.field_key) using v_value,t.merchant_id;
  else execute format('update public.merchants set %I=$1,updated_at=now() where id=$2',t.field_key) using v_value,t.merchant_id; end if;
  insert into public.merchant_kyc_audit_log(merchant_id,field_key,old_value,new_value,reason,changed_by,changed_by_admin,source_ticket_id)
  values(t.merchant_id,t.field_key,t.old_value,v_value,'Merchant request: '||t.reason||coalesce(' | Admin: '||nullif(p_admin_note,''),''),v_admin,true,t.id);
 end if;
 update public.merchant_kyc_correction_tickets set status=p_decision,admin_note=coalesce(p_admin_note,''),reviewed_at=now(),reviewed_by=v_admin where id=t.id;
 insert into public.merchant_notifications(merchant_id,title,message,type,category,reference_type,action_url)
 values(t.merchant_id,case when p_decision='approved' then 'KYC correction approved' else 'KYC correction rejected' end,
 case when p_decision='approved' then 'Your correction for '||t.field_label||' has been approved.' else 'Your correction for '||t.field_label||' was not approved. '||coalesce(p_admin_note,'') end,
 case when p_decision='approved' then 'success' else 'error' end,'kyc','kyc_correction','merchant.html');
end $$;

create or replace function public.merchant_confirm_order_invoice(p_order_id text)
returns timestamptz language plpgsql security definer set search_path='public','pg_temp' as $$
declare o public.orders%rowtype; mid bigint; ts timestamptz:=now();
begin
 if auth.uid() is null then raise exception 'Sign in required'; end if;
 select id into mid from public.merchants where auth_user_id=auth.uid() or user_id=auth.uid() order by id limit 1;
 if mid is null then raise exception 'Merchant profile not found'; end if;
 select * into o from public.orders where merchant_id=mid and (order_id=p_order_id or id::text=p_order_id) for update;
 if not found then raise exception 'Order not found'; end if;
 if o.status<>'accepted' then raise exception 'Invoice can be verified only after accepting the order and before dispatch'; end if;
 if not exists(select 1 from public.merchants where id=mid and signature_url is not null and lower(coalesce(signature_status,''))='verified') then raise exception 'Admin must verify your receipt signature before dispatch'; end if;
 perform set_config('mf.dispatch_compliance_rpc','on',true);
 update public.orders set invoice_downloaded_at=coalesce(invoice_downloaded_at,ts),invoice_verified_at=ts,invoice_verified_by=auth.uid(),updated_at=ts where id=o.id;
 return ts;
end $$;

create or replace function public.merchant_report_invoice_not_verified(p_order_id text)
returns void language plpgsql security definer set search_path='public','pg_temp' as $$
declare o public.orders%rowtype; mid bigint; shop text;
begin
 if auth.uid() is null then raise exception 'Sign in required'; end if;
 select id,coalesce(shop_name,merchant_name,'Merchant') into mid,shop from public.merchants where auth_user_id=auth.uid() or user_id=auth.uid() order by id limit 1;
 if mid is null then raise exception 'Merchant profile not found'; end if;
 select * into o from public.orders where merchant_id=mid and (order_id=p_order_id or id::text=p_order_id);
 if not found then raise exception 'Order not found'; end if;
 if o.invoice_verified_at is null then
  insert into public.dispatch_compliance_alerts(order_id,merchant_id,shop_name,alert_type,message)
  values(o.order_id,mid,shop,'invoice_not_verified','Merchant attempted dispatch without confirming invoice review / download.')
  on conflict(order_id,alert_type) do update set status='open',created_at=now(),message=excluded.message;
 end if;
end $$;

create or replace function public.merchant_confirm_shipping_label_printed(p_order_id text)
returns timestamptz language plpgsql security definer set search_path='public','pg_temp' as $$
declare o public.orders%rowtype; mid bigint; ts timestamptz:=now();
begin
 if auth.uid() is null then raise exception 'Sign in required'; end if;
 select id into mid from public.merchants where auth_user_id=auth.uid() or user_id=auth.uid() order by id limit 1;
 if mid is null then raise exception 'Merchant profile not found'; end if;
 select * into o from public.orders where merchant_id=mid and (order_id=p_order_id or id::text=p_order_id) for update;
 if not found then raise exception 'Order not found'; end if;
 if o.courier_provider is null or o.courier_tracking is null then raise exception 'Courier shipping label is not available for this order'; end if;
 if o.label_downloaded_at is null then raise exception 'Download the shipping label before confirming print and attachment'; end if;
 perform set_config('mf.dispatch_compliance_rpc','on',true);
 update public.orders set label_print_confirmed_at=ts,label_print_confirmed_by=auth.uid() where id=o.id;
 update public.dispatch_compliance_alerts set status='resolved',resolved_at=ts where order_id=o.order_id and alert_type='label_not_printed';
 return ts;
end $$;

create or replace function public.emit_dispatch_compliance_alerts()
returns integer language plpgsql security definer set search_path='public','pg_temp' as $$
declare n integer;
begin
 insert into public.dispatch_compliance_alerts(order_id,merchant_id,shop_name,alert_type,message)
 select o.order_id,o.merchant_id,coalesce(m.shop_name,m.merchant_name,'Merchant'),'label_not_printed',
 'Shipping label was downloaded / made available, but merchant has not confirmed print and packet attachment within 2 minutes.'
 from public.orders o join public.merchants m on m.id=o.merchant_id
 where o.courier_provider is not null and o.courier_tracking is not null and o.label_reminder_at is not null
 and o.label_reminder_at<=now() and o.label_print_confirmed_at is null
 on conflict(order_id,alert_type) do nothing;
 get diagnostics n=row_count; return n;
end $$;

create or replace function public.guard_merchant_dispatch_compliance()
returns trigger language plpgsql set search_path='public','pg_temp' as $$
declare owner_is_merchant boolean; rpc_allowed boolean;
begin
 rpc_allowed:=current_setting('mf.dispatch_compliance_rpc',true)='on';
 if auth.uid() is not null then
  select exists(select 1 from public.merchants m where m.id=old.merchant_id and (m.auth_user_id=auth.uid() or m.user_id=auth.uid())) into owner_is_merchant;
  if owner_is_merchant then
   if new.status='delivered' and old.status is distinct from new.status then raise exception 'Only the assigned Delivery Partner or verified courier webhook can mark an order delivered'; end if;
   if new.status in('dispatching','shipped') and old.status is distinct from new.status and new.invoice_verified_at is null then raise exception 'Dispatch blocked: download and verify the order invoice first'; end if;
   if not rpc_allowed and (new.invoice_verified_at is distinct from old.invoice_verified_at or new.invoice_downloaded_at is distinct from old.invoice_downloaded_at or new.invoice_verified_by is distinct from old.invoice_verified_by or new.label_downloaded_at is distinct from old.label_downloaded_at or new.label_reminder_at is distinct from old.label_reminder_at or new.label_print_confirmed_at is distinct from old.label_print_confirmed_at or new.label_print_confirmed_by is distinct from old.label_print_confirmed_by) then
    raise exception 'Use the secure invoice / shipping-label confirmation action';
   end if;
  end if;
 end if;
 return new;
end $$;
drop trigger if exists orders_merchant_dispatch_compliance on public.orders;
create trigger orders_merchant_dispatch_compliance before update on public.orders for each row execute function public.guard_merchant_dispatch_compliance();

create or replace function public.courier_record_label_download(p_order_id text)
returns void language plpgsql security definer set search_path='public','pg_temp' as $$
begin
 if coalesce(auth.role(),'')<>'service_role' then raise exception 'Service role only'; end if;
 update public.orders set label_downloaded_at=now(),label_reminder_at=now()+interval '2 minutes'
 where order_id=p_order_id and courier_provider is not null and courier_tracking is not null;
 if not found then raise exception 'Courier shipment not found'; end if;
end $$;

revoke all on function public.merchant_submit_kyc_correction(text,text,text,text) from public,anon;
revoke all on function public.admin_update_merchant_kyc_field(bigint,text,text,text) from public,anon;
revoke all on function public.admin_review_merchant_kyc_correction(uuid,text,text) from public,anon;
revoke all on function public.merchant_confirm_order_invoice(text) from public,anon;
revoke all on function public.merchant_report_invoice_not_verified(text) from public,anon;
revoke all on function public.merchant_confirm_shipping_label_printed(text) from public,anon;
revoke all on function public.courier_record_label_download(text) from public,anon,authenticated;
grant execute on function public.merchant_submit_kyc_correction(text,text,text,text) to authenticated;
grant execute on function public.admin_update_merchant_kyc_field(bigint,text,text,text) to authenticated;
grant execute on function public.admin_review_merchant_kyc_correction(uuid,text,text) to authenticated;
grant execute on function public.merchant_confirm_order_invoice(text) to authenticated;
grant execute on function public.merchant_report_invoice_not_verified(text) to authenticated;
grant execute on function public.merchant_confirm_shipping_label_printed(text) to authenticated;
grant execute on function public.courier_record_label_download(text) to service_role;

do $$ begin
 if exists(select 1 from cron.job where jobname='medifinder-dispatch-compliance-alerts') then perform cron.unschedule('medifinder-dispatch-compliance-alerts'); end if;
 perform cron.schedule('medifinder-dispatch-compliance-alerts','* * * * *','select public.emit_dispatch_compliance_alerts()');
exception when undefined_table or insufficient_privilege then
 raise notice 'pg_cron unavailable; Admin alerts require scheduled invocation of emit_dispatch_compliance_alerts().';
end $$;
commit;
