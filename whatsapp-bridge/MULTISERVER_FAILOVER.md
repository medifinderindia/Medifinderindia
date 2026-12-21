# WhatsApp multi-server failover — staged rollout

This rollout uses a Supabase lease to prevent two Baileys processes from owning the same WhatsApp account simultaneously.

## Current stage

- Added `whatsapp_bridge_lease` and service-role-only RPCs:
  - `mf_whatsapp_acquire_bridge_lease(server_id, lease_seconds)`
  - `mf_whatsapp_heartbeat_bridge_lease(server_id, lease_seconds)`
  - `mf_whatsapp_release_bridge_lease(server_id)`
- Lease expiry allows another server to attempt takeover after a crashed or sleeping instance.
- The bridge acquires and heartbeats the lease before connecting; standby instances do not connect or process the queue.
- Set a unique `BRIDGE_SERVER_ID` on every host. Lease loss stops the local socket and queue worker.
- Added encrypted shared auth-state storage using AES-256-GCM; the encryption key is supplied only through `WA_AUTH_ENCRYPTION_KEY` and must match on every host.
- Auth-state read/write RPCs require the current, unexpired lease owner.

## Important validation before enabling a second Baileys host

The bridge now loads and saves credentials and Signal keys through an encrypted shared Supabase auth-state record. This removes the per-host local auth-directory dependency, but it has not yet been validated against a real linked WhatsApp test account in this environment. Do not enable production failover until the ordered migrations are applied and primary/standby takeover, QR pairing, reconnect, key updates, and message delivery have all passed with a separate test number. Never run two active sockets with the same account.

## Safe deployment order

1. Review and apply migrations in order: the existing WhatsApp automation migration, then `202612210002_whatsapp_multiserver_lease.sql`, then `202612210003_whatsapp_shared_auth_state.sql`.
2. Generate one strong `WA_AUTH_ENCRYPTION_KEY` with `openssl rand -base64 32`; set the same value in the private environment of both hosts. Never commit or send it in chat.
3. Deploy one primary and one standby with unique `BRIDGE_SERVER_ID` values and identical server-only secrets.
4. Pair a separate test WhatsApp number once, then test primary shutdown, lease expiry, standby takeover, auth-key persistence, message retry/idempotency, and primary recovery.
5. Keep production automation disabled until all tests pass and recipient opt-in is verified.

## Free-tier caveat

Free services can sleep, restart, or remove local disk. This design is best-effort, not guaranteed 24/7. A lease is not a perfect external fencing mechanism: after a long network pause, verify the old primary is stopped before assuming takeover is safe. Do not count a sleeping host as a healthy standby.
