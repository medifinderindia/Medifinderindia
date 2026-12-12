-- Applied to MediFinder India Supabase project rnpbglinkpsikeszcjcl on 2026-12-12.
-- Allows the Admin dashboard to receive live KYC correction tickets and dispatch compliance alerts.
alter publication supabase_realtime add table public.merchant_kyc_correction_tickets;
alter publication supabase_realtime add table public.dispatch_compliance_alerts;
