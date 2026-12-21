# WhatsApp multi-server failover — staged rollout

This rollout uses a Supabase lease to prevent two Baileys processes from owning the same WhatsApp account simultaneously.

## Current stage

- Added `whatsapp_bridge_lease` and service-role-only RPCs:
  - `mf_whatsapp_acquire_bridge_lease(server_id, lease_seconds)`
  - `mf_whatsapp_heartbeat_bridge_lease(server_id, lease_seconds)`
  - `mf_whatsapp_release_bridge_lease(server_id)`
- Lease expiry allows another server to take over after a crashed or sleeping instance.
- The bridge now acquires and heartbeats the lease before connecting; standby instances do not connect or process the queue.
- Set a unique `BRIDGE_SERVER_ID` on every host. Lease loss stops the local socket and queue worker.
- This is single-leader protection only; it is not seamless failover yet.

## Important blocker before enabling a second Baileys host

Baileys credentials and Signal keys are currently stored in the local `WA_AUTH_DIR`. A second host will not automatically possess the paired session. A lease prevents simultaneous connections, but it does not replicate credentials.

Before automatic failover can be enabled, implement one shared, durable auth-state backend for both hosts (or a carefully tested export/import process) and verify that credentials and Signal keys remain consistent. Do not simply copy an active auth directory while the socket is running. Never run two active sockets with the same account.

## Safe deployment order

1. Review and apply migration `202612210002_whatsapp_multiserver_lease.sql` in Supabase.
2. Implement and test shared durable Baileys auth persistence. Lease-aware startup/heartbeat/shutdown is now wired into the bridge.
3. Only after shared auth persistence exists, deploy one primary and one standby with unique `BRIDGE_SERVER_ID` values and the same server-only secrets. Do not deploy a second live socket before then.
4. Test primary shutdown, lease expiry, standby takeover, message retry/idempotency, and primary recovery using a separate test WhatsApp number.
5. Keep production automation disabled until all tests pass and recipient opt-in is verified.

## Free-tier caveat

Free services can sleep, restart, or remove local disk. This design is best-effort, not guaranteed 24/7. Do not count a sleeping host as a healthy standby.
