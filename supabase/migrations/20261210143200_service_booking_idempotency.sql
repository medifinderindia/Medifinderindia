-- Idempotency keys for service bookings and recovery after a payment-finalization retry.
-- A payment draft may only produce one booking, and a repeated COD tap must return
-- the original booking instead of creating a second one.

alter table public.lab_bookings
  add column if not exists service_payment_draft_id text,
  add column if not exists client_request_id uuid;
alter table public.nurse_bookings
  add column if not exists service_payment_draft_id text,
  add column if not exists client_request_id uuid;
alter table public.ambulance_bookings
  add column if not exists service_payment_draft_id text,
  add column if not exists client_request_id uuid;

create unique index if not exists lab_bookings_service_payment_draft_unique
  on public.lab_bookings (service_payment_draft_id)
  where service_payment_draft_id is not null;
create unique index if not exists nurse_bookings_service_payment_draft_unique
  on public.nurse_bookings (service_payment_draft_id)
  where service_payment_draft_id is not null;
create unique index if not exists ambulance_bookings_service_payment_draft_unique
  on public.ambulance_bookings (service_payment_draft_id)
  where service_payment_draft_id is not null;

create unique index if not exists lab_bookings_user_cod_request_unique
  on public.lab_bookings (user_id, client_request_id)
  where client_request_id is not null;
create unique index if not exists nurse_bookings_user_cod_request_unique
  on public.nurse_bookings (user_id, client_request_id)
  where client_request_id is not null;
create unique index if not exists ambulance_bookings_user_cod_request_unique
  on public.ambulance_bookings (user_id, client_request_id)
  where client_request_id is not null;

comment on column public.lab_bookings.service_payment_draft_id is
  'Internal idempotency reference for one verified FamGateway service payment draft.';
comment on column public.nurse_bookings.service_payment_draft_id is
  'Internal idempotency reference for one verified FamGateway service payment draft.';
comment on column public.ambulance_bookings.service_payment_draft_id is
  'Internal idempotency reference for one verified FamGateway service payment draft.';
comment on column public.lab_bookings.client_request_id is
  'Client-generated idempotency key for a COD booking request; not a payment reference.';
comment on column public.nurse_bookings.client_request_id is
  'Client-generated idempotency key for a COD booking request; not a payment reference.';
comment on column public.ambulance_bookings.client_request_id is
  'Client-generated idempotency key for a COD booking request; not a payment reference.';
