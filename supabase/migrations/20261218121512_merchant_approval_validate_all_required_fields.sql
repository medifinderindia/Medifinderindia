-- Require every mandatory merchant identity, contact, address, business and bank field
-- to be complete and correctly formatted before admin KYC approval.
-- Pharmacy-specific licence, pharmacist, proprietor PAN and agreement checks remain.
create or replace function public.approve_merchant_license(merchant_id_input bigint)
returns void
language plpgsql
security definer
set search_path to 'public','extensions','pg_temp'
as $function$
declare
  m public.merchants%rowtype;
  profile_phone text;
  category_text text;
  phone_digits text;
  required_agreement_version constant text := 'pharmacy-partnership-2026-12-17-v1';
begin
  if not private.admin_can('kyc.write') then raise exception 'admin only'; end if;
  select * into m from public.merchants where id = merchant_id_input for update;
  if not found then raise exception 'merchant not found'; end if;
  select p.phone into profile_phone from public.profiles p
   where p.id::text = m.auth_user_id::text or p.id::text = m.user_id::text limit 1;
  category_text := lower(coalesce(m.business_category,''));
  phone_digits := regexp_replace(coalesce(m.phone,profile_phone,''),'[^0-9]','','g');

  if nullif(btrim(m.email),'') is null or m.email !~* '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' then raise exception 'Cannot verify merchant: valid email address is missing'; end if;
  if length(right(phone_digits,10)) <> 10 then raise exception 'Cannot verify merchant: valid 10-digit mobile number is missing'; end if;
  if nullif(btrim(m.shop_name),'') is null or nullif(btrim(m.owner_name),'') is null then raise exception 'Cannot verify merchant: shop name or proprietor name is missing'; end if;
  if nullif(btrim(m.address),'') is null or nullif(btrim(m.city),'') is null or nullif(btrim(m.district),'') is null or nullif(btrim(m.state),'') is null or coalesce(m.pincode,'') !~ '^[0-9]{6}$' then raise exception 'Cannot verify merchant: complete shop address and valid 6-digit PIN code are required'; end if;
  if nullif(btrim(m.business_category),'') is null then raise exception 'Cannot verify merchant: business category is missing'; end if;
  if nullif(btrim(m.business_proof_img),'') is null then raise exception 'Cannot verify merchant: business proof document is missing'; end if;
  if nullif(btrim(m.id_proof_type),'') is null or nullif(btrim(m.id_proof_number),'') is null or nullif(btrim(m.id_proof_img),'') is null then raise exception 'Cannot verify merchant: identity type, number or document is missing'; end if;
  if (m.id_proof_type = 'Aadhaar' and m.id_proof_number !~ '^[2-9][0-9]{11}$') or (m.id_proof_type = 'PAN' and m.id_proof_number !~* '^[A-Z]{5}[0-9]{4}[A-Z]$') or (m.id_proof_type = 'Voter ID' and m.id_proof_number !~* '^[A-Z]{3}[0-9]{7}$') or (m.id_proof_type = 'Passport' and m.id_proof_number !~* '^[A-Z][0-9]{7}$') or m.id_proof_type not in ('Aadhaar','PAN','Voter ID','Passport') then raise exception 'Cannot verify merchant: identity document number format is invalid'; end if;
  if nullif(btrim(m.bank_account_holder),'') is null or nullif(btrim(m.bank_no),'') is null or m.bank_no !~ '^[0-9]{9,18}$' or nullif(btrim(m.ifsc_code),'') is null or m.ifsc_code !~* '^[A-Z]{4}0[A-Z0-9]{6}$' or nullif(btrim(m.bank_image),'') is null then raise exception 'Cannot verify merchant: valid bank holder, account number, IFSC and bank proof are required'; end if;
  if nullif(btrim(m.signature_url),'') is null then raise exception 'Cannot verify merchant: mandatory receipt signature is missing'; end if;

  if category_text ~ '(pharmacy|medical store|retail pharmacy)' then
    if nullif(btrim(m.license_id),'') is null or nullif(btrim(m.license_img),'') is null then raise exception 'Cannot verify merchant: drug licence number or document is missing'; end if;
    if m.license_expiry is null or m.license_expiry < current_date then raise exception 'Cannot verify merchant: drug licence is expired or expiry date is missing'; end if;
    if nullif(btrim(m.pharmacist_name),'') is null or nullif(btrim(m.pharmacist_reg_no),'') is null or nullif(btrim(m.pharmacist_img),'') is null then raise exception 'Cannot verify merchant: registered pharmacist name, registration number or proof is missing'; end if;
    if nullif(btrim(m.proprietor_pan),'') is null or m.proprietor_pan !~ '^[A-Z]{5}[0-9]{4}[A-Z]$' or nullif(btrim(m.proprietor_pan_img),'') is null then raise exception 'Cannot verify merchant: valid proprietor PAN number and PAN document are required'; end if;
    if m.agreement_accepted_at is null or m.agreement_version is distinct from required_agreement_version or not exists (select 1 from public.partner_policy_acceptances a where a.partner_type='merchant' and a.partner_id=m.id::text and a.auth_user_id=coalesce(m.auth_user_id,m.user_id) and a.terms_version=required_agreement_version) then raise exception 'Cannot verify merchant: current Pharmacy Partnership Agreement has not been accepted'; end if;
  end if;

  update public.merchants set license_status='verified',bank_status='verified',signature_status='verified',signature_reviewed_at=now(),status='active',partner_application_status='approved',partner_status_reason=null,partner_status_updated_at=now(),kyc_status='approved',kyc_rejection_reason='' where id=merchant_id_input;
  update public.merchant_kyc set verified=true,status='verified',verified_at=now(),rejection_reason='' where merchant_id=merchant_id_input;
end;
$function$;