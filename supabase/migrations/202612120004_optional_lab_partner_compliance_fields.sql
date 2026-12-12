-- Optional compliance metadata for sample collection / diagnostic partners.
-- Fields are nullable because applicability depends on the partner's legal role and service scope.
alter table public.collector_kyc
  add column if not exists partner_type text,
  add column if not exists lab_name text,
  add column if not exists clinical_establishment_no text,
  add column if not exists clinical_establishment_doc_url text,
  add column if not exists trade_license_no text,
  add column if not exists trade_license_doc_url text,
  add column if not exists bmw_authorization_no text,
  add column if not exists bmw_authorization_doc_url text,
  add column if not exists nabl_iso_type text,
  add column if not exists nabl_iso_no text,
  add column if not exists nabl_iso_doc_url text,
  add column if not exists pathologist_name text,
  add column if not exists pathologist_qualification text,
  add column if not exists pathologist_registration_no text,
  add column if not exists pathologist_doc_url text,
  add column if not exists home_collection_capability text,
  add column if not exists technician_count text,
  add column if not exists home_collection_pincodes text,
  add column if not exists proposed_commission_percent text,
  add column if not exists commission_basis text;
