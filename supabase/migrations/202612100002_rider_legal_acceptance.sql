-- Record explicit acceptance of the Rider Delivery Partner Agreement and Rider Privacy Policy.
-- The table stores document versions and server timestamp; it does not store a browser-supplied identity.

create table if not exists public.rider_legal_acceptances (
    id uuid primary key default gen_random_uuid(),
    rider_id bigint not null references public.riders(id) on delete cascade,
    auth_user_id uuid not null default auth.uid(),
    terms_version text not null,
    privacy_version text not null,
    acceptance_source text not null default 'rider_kyc_submission',
    accepted_at timestamptz not null default now()
);

create index if not exists rider_legal_acceptances_rider_accepted_idx
    on public.rider_legal_acceptances (rider_id, accepted_at desc);

alter table public.rider_legal_acceptances enable row level security;

drop policy if exists rider_legal_acceptances_select_own_or_admin
    on public.rider_legal_acceptances;
create policy rider_legal_acceptances_select_own_or_admin
    on public.rider_legal_acceptances
    for select to authenticated
    using (
        (select public.is_admin())
        or (
            auth_user_id = (select auth.uid())
            and exists (
                select 1 from public.riders r
                where r.id = rider_legal_acceptances.rider_id
                  and r.auth_user_id = (select auth.uid())
            )
        )
    );

drop policy if exists rider_legal_acceptances_insert_own
    on public.rider_legal_acceptances;
create policy rider_legal_acceptances_insert_own
    on public.rider_legal_acceptances
    for insert to authenticated
    with check (
        auth_user_id = (select auth.uid())
        and exists (
            select 1 from public.riders r
            where r.id = rider_legal_acceptances.rider_id
              and r.auth_user_id = (select auth.uid())
        )
    );

grant select, insert on public.rider_legal_acceptances to authenticated;
