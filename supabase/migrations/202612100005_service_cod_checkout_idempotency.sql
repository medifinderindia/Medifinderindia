-- Idempotency for COD service bookings created through service-famgateway.
alter table public.service_payment_drafts
  add column if not exists client_request_id text;

create unique index if not exists service_payment_drafts_cod_request_unique
  on public.service_payment_drafts(user_id,service_type,client_request_id)
  where client_request_id is not null and payment_method='cod';

comment on column public.service_payment_drafts.client_request_id is
  'Client-generated idempotency key for COD service booking requests; does not contain payment secrets.';
