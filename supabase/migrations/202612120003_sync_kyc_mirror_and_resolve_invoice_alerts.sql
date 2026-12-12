-- Applied to MediFinder India Supabase project rnpbglinkpsikeszcjcl on 2026-12-12.
-- Keep the legacy merchant_kyc review row aligned with canonical merchants KYC fields.
create or replace function public.sync_merchant_kyc_mirror(p_merchant_id bigint)
returns void language plpgsql security definer set search_path='public','pg_temp'
as $$
declare m public.merchants%rowtype; k public.merchant_kyc%rowtype;
begin
 select * into m from public.merchants where id=p_merchant_id;
 if not found then return; end if;
 select * into k from public.merchant_kyc where merchant_id=p_merchant_id and kyc_type='license' order by created_at desc limit 1;
 if found then
  update public.merchant_kyc set license_no=coalesce(m.license_id,''),license_img=coalesce(m.license_img,''),
   aadhaar_number=case when lower(coalesce(m.id_proof_type,''))='aadhaar' then coalesce(m.id_proof_number,'') else '' end,
   aadhaar_img=case when lower(coalesce(m.id_proof_type,''))='aadhaar' then coalesce(m.id_proof_img,'') else '' end,
   pan_number=case when lower(coalesce(m.id_proof_type,''))='pan' then coalesce(m.id_proof_number,'') else '' end,
   pan_img=case when lower(coalesce(m.id_proof_type,''))='pan' then coalesce(m.id_proof_img,'') else '' end
  where id=k.id;
 else
  insert into public.merchant_kyc(merchant_id,kyc_type,license_no,license_img,aadhaar_number,aadhaar_img,pan_number,pan_img,status,verified,rejection_reason)
  values(p_merchant_id,'license',coalesce(m.license_id,''),coalesce(m.license_img,''),
   case when lower(coalesce(m.id_proof_type,''))='aadhaar' then coalesce(m.id_proof_number,'') else '' end,
   case when lower(coalesce(m.id_proof_type,''))='aadhaar' then coalesce(m.id_proof_img,'') else '' end,
   case when lower(coalesce(m.id_proof_type,''))='pan' then coalesce(m.id_proof_number,'') else '' end,
   case when lower(coalesce(m.id_proof_type,''))='pan' then coalesce(m.id_proof_img,'') else '' end,'verified',true,'');
 end if;
end $$;
revoke all on function public.sync_merchant_kyc_mirror(bigint) from public,anon,authenticated;

-- An invoice alert is automatically cleared after the merchant completes the secure invoice confirmation.
create or replace function public.merchant_confirm_order_invoice(p_order_id text)
returns timestamptz language plpgsql security definer set search_path='public','pg_temp'
as $$
declare o public.orders%rowtype; mid bigint; ts timestamptz:=now();
begin
 if auth.uid() is null then raise exception 'Sign in required'; end if;
 select id into mid from public.merchants where auth_user_id=auth.uid() or user_id=auth.uid() order by id limit 1;
 if mid is null then raise exception 'Merchant profile not found'; end if;
 select * into o from public.orders where merchant_id=mid and (order_id=p_order_id or id::text=p_order_id) for update;
 if not found then raise exception 'Order not found'; end if;
 if o.status<>'accepted' then raise exception 'Invoice can be verified only after accepting the order and before dispatch'; end if;
 if not exists(select 1 from public.merchants where id=mid and signature_url is not null and lower(coalesce(signature_status,''))='verified') then raise exception 'Admin must verify your receipt signature before dispatch'; end if;
 if not exists(select 1 from public.invoice_signoffs s where s.doc_type='order' and s.doc_ref=o.id::text and s.signed_by=auth.uid()) then
  raise exception 'Invoice is not e-verified yet. Open the invoice and tap Verify invoice or Sign manually first.';
 end if;
 perform set_config('mf.dispatch_compliance_rpc','on',true);
 update public.orders set invoice_downloaded_at=coalesce(invoice_downloaded_at,ts),invoice_verified_at=ts,invoice_verified_by=auth.uid(),updated_at=ts where id=o.id;
 update public.dispatch_compliance_alerts set status='resolved',resolved_at=ts where order_id=o.order_id and alert_type='invoice_not_verified';
 return ts;
end $$;

-- Keep legacy KYC mirror fields current for any approved admin correction.
create or replace function public.sync_merchant_kyc_after_update()
returns trigger language plpgsql security definer set search_path='public','pg_temp'
as $$
begin
 if old.license_id is distinct from new.license_id
    or old.license_img is distinct from new.license_img
    or old.id_proof_type is distinct from new.id_proof_type
    or old.id_proof_number is distinct from new.id_proof_number
    or old.id_proof_img is distinct from new.id_proof_img then
  perform public.sync_merchant_kyc_mirror(new.id);
 end if;
 return new;
end $$;
revoke all on function public.sync_merchant_kyc_after_update() from public,anon,authenticated;
drop trigger if exists merchants_sync_kyc_mirror on public.merchants;
create trigger merchants_sync_kyc_mirror after update of license_id,license_img,id_proof_type,id_proof_number,id_proof_img
on public.merchants for each row execute function public.sync_merchant_kyc_after_update();
