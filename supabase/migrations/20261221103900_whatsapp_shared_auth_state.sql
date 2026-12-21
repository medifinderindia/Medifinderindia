-- Encrypted shared Baileys auth-state. Encryption is performed by each bridge using WA_AUTH_ENCRYPTION_KEY.
-- RPCs only permit the current, unexpired lease owner to read or write the auth blob.
begin;

create table if not exists public.whatsapp_bridge_auth_state (
  singleton boolean primary key default true check (singleton = true),
  encrypted_state text not null,
  updated_at timestamptz not null default now()
);
alter table public.whatsapp_bridge_auth_state enable row level security;
revoke all on public.whatsapp_bridge_auth_state from public, anon, authenticated;

create or replace function public.mf_whatsapp_load_auth_state(p_server_id text)
returns text
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare result text;
begin
  if p_server_id is null or not exists (
    select 1 from public.whatsapp_bridge_lease
    where singleton = true and lease_owner = p_server_id and lease_expires_at > now()
  ) then
    raise exception 'Bridge lease required to read auth state';
  end if;
  select encrypted_state into result from public.whatsapp_bridge_auth_state where singleton = true;
  return result;
end;
$$;

create or replace function public.mf_whatsapp_save_auth_state(p_server_id text, p_encrypted_state text)
returns boolean
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
begin
  if p_encrypted_state is null or length(p_encrypted_state) > 8000000 then
    raise exception 'Invalid encrypted auth-state payload';
  end if;
  if p_server_id is null or not exists (
    select 1 from public.whatsapp_bridge_lease
    where singleton = true and lease_owner = p_server_id and lease_expires_at > now()
  ) then
    raise exception 'Bridge lease required to write auth state';
  end if;
  insert into public.whatsapp_bridge_auth_state(singleton, encrypted_state, updated_at)
  values (true, p_encrypted_state, now())
  on conflict (singleton) do update
    set encrypted_state = excluded.encrypted_state, updated_at = now();
  return true;
end;
$$;

revoke all on function public.mf_whatsapp_load_auth_state(text) from public, anon, authenticated;
revoke all on function public.mf_whatsapp_save_auth_state(text, text) from public, anon, authenticated;
grant execute on function public.mf_whatsapp_load_auth_state(text) to service_role;
grant execute on function public.mf_whatsapp_save_auth_state(text, text) to service_role;

commit;
