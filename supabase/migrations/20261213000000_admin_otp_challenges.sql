-- One-time SMS OTP challenges for every Admin login.
-- Only the service role can read or mutate this table.
create table if not exists private.admin_otp_challenges (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  session_id uuid not null,
  otp_hash text not null,
  phone_last4 text not null,
  expires_at timestamptz not null,
  attempts integer not null default 0 check (attempts >= 0 and attempts <= 5),
  consumed_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists admin_otp_challenges_expiry_idx
  on private.admin_otp_challenges (expires_at);
alter table private.admin_otp_challenges enable row level security;
revoke all on table private.admin_otp_challenges from public, anon, authenticated;
grant all on table private.admin_otp_challenges to service_role;
