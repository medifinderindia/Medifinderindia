-- UPI and passbook are optional alternatives, not mandatory KYC blockers.
-- Verified bank account holder, account number and IFSC remain required for settlements.
alter table public.collector_kyc
  alter column upi_id drop not null,
  alter column passbook_url drop not null;
