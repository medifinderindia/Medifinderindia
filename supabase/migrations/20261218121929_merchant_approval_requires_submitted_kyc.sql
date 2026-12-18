-- A merchant can only be marked approved after an actual KYC submission.
-- GSTIN remains optional, but if supplied it must have a valid format.
begin;
create or replace function private.guard_merchant_kyc_approval_submission()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.kyc_status = 'approved' and old.kyc_status is distinct from 'approved' then
    if new.kyc_submitted_at is null then
      raise exception 'Cannot verify merchant: KYC application has not been submitted';
    end if;
    if lower(coalesce(old.kyc_status,'')) not in ('pending_review','submitted','under_review') then
      raise exception 'Cannot verify merchant: only a submitted KYC application can be approved';
    end if;
    if nullif(btrim(new.gstin),'') is not null
       and upper(btrim(new.gstin)) !~ '^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$' then
      raise exception 'Cannot verify merchant: GSTIN format is invalid';
    end if;
  end if;
  return new;
end;
$$;
drop trigger if exists merchants_require_kyc_submission_before_approval on public.merchants;
create trigger merchants_require_kyc_submission_before_approval
before update of kyc_status on public.merchants
for each row execute function private.guard_merchant_kyc_approval_submission();
revoke all on function private.guard_merchant_kyc_approval_submission() from public, anon, authenticated;
commit;