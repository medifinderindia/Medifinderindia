-- MediFinder WhatsApp multi-server coordinator.
-- This is a single-leader lease: only one Baileys instance may own the WhatsApp session.
-- It does NOT replicate Baileys credentials; shared auth persistence is a separate required step.
begin;

create table if not exists public.whatsapp_bridge_lease (
  singleton boolean primary key default true check (singleton = true),
  lease_owner text,
  lease_expires_at timestamptz,
  last_heartbeat_at timestamptz,
  updated_at timestamptz not null default now()
);

alter table public.whatsapp_bridge_lease enable row level security;
revoke all on public.whatsapp_bridge_lease from anon, authenticated;
revoke all on public.whatsapp_bridge_lease from public;

insert into public.whatsapp_bridge_lease(singleton)
values (true)
on conflict (singleton) do nothing;

create or replace function public.mf_whatsapp_acquire_bridge_lease(
  p_server_id text,
  p_lease_seconds integer default 90
) returns boolean
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare acquired boolean := false;
begin
  if p_server_id is null or length(trim(p_server_id)) < 3 or length(p_server_id) > 100 then
    return false;
  end if;
  if p_lease_seconds < 30 or p_lease_seconds > 300 then
    return false;
  end if;

  update public.whatsapp_bridge_lease
  set lease_owner = p_server_id,
      lease_expires_at = now() + make_interval(secs => p_lease_seconds),
      last_heartbeat_at = now(),
      updated_at = now()
  where singleton = true
    and (
      lease_owner = p_server_id
      or lease_expires_at is null
      or lease_expires_at < now()
    );
  acquired := found;
  return acquired;
end;
$$;

create or replace function public.mf_whatsapp_heartbeat_bridge_lease(
  p_server_id text,
  p_lease_seconds integer default 90
) returns boolean
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
begin
  if p_server_id is null or p_lease_seconds < 30 or p_lease_seconds > 300 then
    return false;
  end if;
  update public.whatsapp_bridge_lease
  set lease_expires_at = now() + make_interval(secs => p_lease_seconds),
      last_heartbeat_at = now(),
      updated_at = now()
  where singleton = true
    and lease_owner = p_server_id
    and lease_expires_at > now();
  return found;
end;
$$;

create or replace function public.mf_whatsapp_release_bridge_lease(
  p_server_id text
) returns boolean
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
begin
  update public.whatsapp_bridge_lease
  set lease_owner = null,
      lease_expires_at = null,
      updated_at = now()
  where singleton = true and lease_owner = p_server_id;
  return found;
end;
$$;

revoke all on function public.mf_whatsapp_acquire_bridge_lease(text, integer) from public, anon, authenticated;
revoke all on function public.mf_whatsapp_heartbeat_bridge_lease(text, integer) from public, anon, authenticated;
revoke all on function public.mf_whatsapp_release_bridge_lease(text) from public, anon, authenticated;
grant execute on function public.mf_whatsapp_acquire_bridge_lease(text, integer) to service_role;
grant execute on function public.mf_whatsapp_heartbeat_bridge_lease(text, integer) to service_role;
grant execute on function public.mf_whatsapp_release_bridge_lease(text) to service_role;

commit;
