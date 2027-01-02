
create or replace function public.mf_admin_review_chamber_payout_account(p_chamber_id uuid,p_status text,p_note text default null)
returns table(chamber_id uuid,verification_status text,admin_note text,verified_at timestamptz)
language plpgsql security definer set search_path to ''
as $function$
declare v_status text:=lower(btrim(coalesce(p_status,'')));
begin
  if auth.uid() is null or not private.mf_is_active_admin() then raise exception 'Admin access required' using errcode='42501'; end if;
  if v_status not in ('verified','rejected','pending') then raise exception 'Invalid payout account review status' using errcode='22023'; end if;
  update public.chamber_payout_accounts a set verification_status=v_status,
    admin_note=nullif(btrim(coalesce(p_note,'')),''),
    verified_by=case when v_status='verified' then auth.uid() else null end,
    verified_at=case when v_status='verified' then now() else null end,updated_at=now()
  where a.chamber_id=p_chamber_id;
  if not found then raise exception 'Chamber payout account not found' using errcode='P0002'; end if;
  return query select a.chamber_id,a.verification_status,a.admin_note,a.verified_at from public.chamber_payout_accounts a where a.chamber_id=p_chamber_id;
end;
$function$;
revoke all on function public.mf_admin_review_chamber_payout_account(uuid,text,text) from public,anon;
grant execute on function public.mf_admin_review_chamber_payout_account(uuid,text,text) to authenticated;
