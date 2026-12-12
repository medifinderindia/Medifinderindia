-- Applied to MediFinder India Supabase project rnpbglinkpsikeszcjcl on 2026-12-12.
-- The invoice page already has an e-verification / signature flow using sign_invoice().
-- Dispatch confirmation must require that authenticated merchant's actual invoice_signoffs row.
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
 if not exists(select 1 from public.merchants where id=mid and signature_url is not null and lower(coalesce(signature_status,''))='verified') then
  raise exception 'Admin must verify your receipt signature before dispatch';
 end if;
 if not exists(select 1 from public.invoice_signoffs s where s.doc_type='order' and s.doc_ref=o.id::text and s.signed_by=auth.uid()) then
  raise exception 'Invoice is not e-verified yet. Open the invoice and tap Verify invoice or Sign manually first.';
 end if;
 perform set_config('mf.dispatch_compliance_rpc','on',true);
 update public.orders set invoice_downloaded_at=coalesce(invoice_downloaded_at,ts),invoice_verified_at=ts,invoice_verified_by=auth.uid(),updated_at=ts where id=o.id;
 update public.dispatch_compliance_alerts set status='resolved',resolved_at=ts where order_id=o.order_id and alert_type='invoice_not_verified';
 return ts;
end $$;
