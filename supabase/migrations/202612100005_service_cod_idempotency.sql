-- Idempotency key for service COD booking requests (Lab / Nurse / Ambulance).
-- The Edge Function reuses the same request if the browser retries after a timeout.
alter table public.service_payment_drafts
  add column if not exists client_request_id uuid;

create unique index if not exists service_payment_drafts_cod_request_unique
  on public.service_payment_drafts(user_id, service_type, payment_method, client_request_id)
  where payment_method = 'cod' and client_request_id is not null;

create index if not exists service_payment_drafts_user_service_created_idx
  on public.service_payment_drafts(user_id, service_type, created_at desc);
