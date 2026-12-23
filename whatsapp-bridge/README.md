# MediFinder India — WhatsApp bridge (unofficial)

This service uses Baileys and the existing Supabase transactional notification queue. It is not the official Meta WhatsApp Business Platform. Use a separate test WhatsApp number: WhatsApp may log out or restrict accounts that use unofficial automation.

## Free hosting: Render Free (best-effort)

The repository includes a root-level `render.yaml` blueprint for a free Render Web Service. The service may spin down after inactivity; this is acceptable only if you are comfortable with WhatsApp notifications being delayed until the bridge is awake again.

- Render Free does not provide a persistent disk. This bridge stores Baileys credentials and Signal keys as an AES-256-GCM encrypted blob in a private Supabase table, so a restart can restore the session without relying on local disk.
- The service can sleep while idle. When it is asleep, WhatsApp is disconnected and cannot receive incoming WhatsApp messages or send queued notifications.
- Open the public `/wake` URL to wake the service. Wait for it to start, then use the protected `/health` endpoint to confirm `connected: true`. A first wake request may take time; refresh after the service has started.
- When awake and connected, the worker checks the Supabase queue and sends eligible messages. If it sleeps again, messages remain queued in Supabase until the next wake.
- This is not guaranteed delivery timing, 24/7 uptime, or a production-grade emergency messaging channel. Do not rely on it for urgent medical or ambulance communications.

## Deploy

1. Review and merge the WhatsApp bridge pull request only after CI passes and the Supabase migrations below have been reviewed. Do not deploy the OpenWA scaffold.
2. Create a Render account and connect the `medifinderindia/Medifinderindia` GitHub repository. Select the branch containing this bridge update and deploy using the repository's `render.yaml` Blueprint.
3. In Render, set these secret environment variables for the bridge service:
   - `SUPABASE_URL=https://rnpbglinkpsikeszcjcl.supabase.co`
   - `SUPABASE_SERVICE_ROLE_KEY`: Supabase Project Settings → API Keys → service-role/secret key. Never paste it into GitHub, frontend code, or chat.
   - `BRIDGE_ACCESS_KEY`: generate a long random secret locally (for example, `openssl rand -hex 32`).
   - `WA_AUTH_ENCRYPTION_KEY`: generate once using `openssl rand -base64 32`. Save it securely; it must remain identical for every restart/host using this shared session.
   - `BRIDGE_SERVER_ID=render-primary` (unique per running host).
4. Apply and verify the ordered migrations in the next section before expecting the bridge to connect. The bridge must remain disabled/dry-run until test pairing and end-to-end tests pass.
5. Deploy the service. Open `https://YOUR-RENDER-SERVICE.onrender.com/wake` once to wake it. Then open `/pair` with HTTP Basic Auth username `admin` and the `BRIDGE_ACCESS_KEY` as password. Scan the QR using WhatsApp → Linked devices → Link a device.
6. Open `/health` with the same Basic Auth. Confirm `connected: true`, `auth_persistence_healthy: true`, and `lease_owned: true`. Restart the service once and verify it reconnects without a new QR.

Do not publish the QR page or share the wake URL as an authentication mechanism. The `/wake` endpoint exposes no connection status or secrets; `/health`, `/status`, and `/pair` remain protected.

## Database migration order

Review and apply in order:
1. `20261221103700_whatsapp_baileys_automation.sql`
2. `20261221103800_whatsapp_multiserver_lease.sql`
3. `20261221103900_whatsapp_shared_auth_state.sql`

The live database may already contain parts of the WhatsApp queue/settings schema. Check Supabase migration history and current objects before applying anything; do not blindly re-run or manually duplicate schema changes. The lease and encrypted auth-state migrations are in the feature branch until its pull request is merged.

## Safety defaults

- Keep `whatsapp_automation_settings.automation_enabled=false` and `dry_run=true` until the separate test number is paired and end-to-end tests pass.
- Customer, merchant and rider messages require the matching recipient's explicit transactional/all opt-in in `whatsapp_opt_ins`.
- Admin numbers remain disabled until manually confirmed and enabled in `whatsapp_notification_contacts`.
- Message templates intentionally omit medicine names, prescriptions, diagnoses and other sensitive health information.
- Service-role key, bridge key and encryption key are server-only secrets. Never put them in HTML, Android app code, GitHub, or this chat.
- Baileys auth-state is encrypted with AES-256-GCM before being stored in a private Supabase table. All hosts must use the same `WA_AUTH_ENCRYPTION_KEY`; never change it after pairing unless you intentionally re-pair.
- A Supabase lease allows only one bridge worker to own the WhatsApp session. Use a unique `BRIDGE_SERVER_ID` per host. Do not run two active sockets for the same WhatsApp account.
- Baileys is unofficial and may be blocked or logged out. Obtain consent, send only expected transactional notifications, and do not use it for bulk promotional messages.

## Queue and endpoints

The bridge polls `whatsapp_message_queue` for eligible `queued` rows, uses idempotency/status updates and bounded retries, and sends only when the provider is Baileys, automation is enabled, dry-run is off, a valid lease is owned, the WhatsApp socket is connected, and auth persistence is healthy. If Render is asleep, the queue remains in Supabase until the service wakes and reconnects.

- `GET /wake` — public wake-up response only; no private status is returned.
- `GET /health` — private connection/worker health (Basic Auth required).
- `GET /status` — private pairing status (Basic Auth required).
- `GET /pair` — private QR page (Basic Auth required). Never share this URL.

The existing migration maps pharmacy order events and nurse, lab, ambulance and doctor booking status events. Every recipient still needs explicit transactional WhatsApp opt-in; admin contacts must be configured separately. Do not rely on this free/sleeping service for emergency alerts or live ambulance tracking.
