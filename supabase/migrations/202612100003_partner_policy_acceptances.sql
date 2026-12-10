-- Store versioned affirmative acceptance for all non-rider partner onboarding flows.
create table if not exists public.partner_policy_acceptances (
  id uuid primary key default gen_random_uuid(),
  auth_user_id uuid not null default auth.uid(),
  partner_type text not null check (partner_type in ('merchant','nurse','ambulance','sample_collector')),
  partner_id text not null,
  terms_version text not null,
  privacy_version text not null,
  acceptance_source text not null default 'partner_kyc_submission',
  accepted_at timestamptz not null default now()
);

create index if not exists partner_policy_acceptances_owner_idx
  on public.partner_policy_acceptances (auth_user_id, partner_type, accepted_at desc);

alter table public.partner_policy_acceptances enable row level security;

drop policy if exists "partners read own policy acceptances" on public.partner_policy_acceptances;
create policy "partners read own policy acceptances"
  on public.partner_policy_acceptances for select to authenticated
  using (auth_user_id = auth.uid() or public.is_admin());

drop policy if exists "partners record own policy acceptance" on public.partner_policy_acceptances;
create policy "partners record own policy acceptance"
  on public.partner_policy_acceptances for insert to authenticated
  with check (
    auth_user_id = auth.uid()
    and (
      (partner_type = 'merchant' and exists (
        select 1 from public.merchants m
        where m.id::text = partner_id
          and (m.auth_user_id = auth.uid() or m.user_id = auth.uid())
      ))
      or (partner_type = 'nurse' and exists (
        select 1 from public.nurses n
        where n.id::text = partner_id and n.auth_user_id = auth.uid()
      ))
      or (partner_type = 'ambulance' and exists (
        select 1 from public.ambulance_drivers d
        where d.id::text = partner_id and d.auth_user_id = auth.uid()
      ))
      or (partner_type = 'sample_collector' and exists (
        select 1 from public.sample_collectors c
        where c.id::text = partner_id and c.auth_user_id = auth.uid()
      ))
    )
  );

grant select, insert on public.partner_policy_acceptances to authenticated;
