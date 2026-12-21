# MediFinder India — WhatsApp bridge (unofficial)

This is an optional self-hosted WhatsApp Web bridge using Baileys. It is **not** an official WhatsApp Business API and may be blocked or logged out by WhatsApp. Use a separate test number, not the primary business number.

## Safety defaults

- Database automation must remain disabled and dry-run enabled until pairing and consent setup are complete.
- Customer, merchant and rider messages are queued only when the matching phone has a transactional/all opt-in in `whatsapp_opt_ins`.
- Admin numbers are disabled until manually enabled in `whatsapp_notification_contacts`.
- Message bodies intentionally omit medicine names, prescriptions and diagnosis details.
- Service-role key and bridge key are server-only secrets. Never put them in HTML or GitHub.
- The Supabase lease allows only one bridge worker to own the WhatsApp session. Set a unique `BRIDGE_SERVER_ID` per host.
- Baileys credentials and Signal keys are stored as an AES-256-GCM encrypted blob in a private Supabase table. Every host must use the same `WA_AUTH_ENCRYPTION_KEY`; never commit or share it in chat. The database RPCs permit reads/writes only from the current lease owner. This implementation still requires staged testing with a separate WhatsApp test number before production.

## Run on a spare Android phone with Termux

This is the zero-hosting-cost test route. It is best-effort: Android battery management, Wi-Fi/mobile data, and Termux being stopped can disconnect it. It is not a 24/7 guarantee.

1. Install **Termux** from its official F-Droid/GitHub distribution (not the outdated Play Store build).
2. Open Termux and run:

   ```sh
   pkg update -y
   pkg install -y nodejs-lts git nano openssl
   git clone --depth 1 --single-branch --branch feat/whatsapp-multiserver-failover https://github.com/medifinderindia/Medifinderindia.git
   cd Medifinderindia/whatsapp-bridge
   cp .env.example .env
   nano .env
   ```

3. Fill `.env` locally on the spare phone:
   - `SUPABASE_URL=https://rnpbglinkpsikeszcjcl.supabase.co`
   - `SUPABASE_SERVICE_ROLE_KEY`: paste the project's service-role/secret key from Supabase Project Settings → API Keys. Keep it only in this private file.
   - `BRIDGE_ACCESS_KEY`: generate locally with `openssl rand -hex 32`.
   - `BRIDGE_SERVER_ID=android-primary`
   - `WA_AUTH_ENCRYPTION_KEY`: generate locally with `openssl rand -base64 32`. Keep the value safe; all future bridge hosts must use this exact same value.
   - Keep `PORT=3000`, `QUEUE_POLL_MS=5000`, and `LOG_LEVEL=info`.
   Save in nano with Ctrl+O, Enter, then Ctrl+X. Never send these secrets in chat or commit `.env`.
4. Apply and verify the database migrations in order (see the next section) before starting the bridge.
5. Start it:

   ```sh
   bash termux-start.sh
   ```

   Keep Termux open. If available, disable battery optimization for Termux. The launcher requests a wake lock when the Termux:API command is installed.
6. To open the QR page from your computer, keep both devices on the same Wi-Fi. In a second Termux session run `ip route get 1.1.1.1` and note the `src` IP address. On the computer open `http://PHONE_LAN_IP:3000/pair`, then sign in with username `admin` and the locally saved `BRIDGE_ACCESS_KEY` as password. Do not expose port 3000 to the public internet.
7. On the spare phone, open WhatsApp → Linked devices → Link a device and scan the QR shown on the computer. Refresh `/status` or `/health` until it reports connected.

If the bridge phone and QR viewer cannot be on the same local network, use a private persistent host with HTTPS instead. Never publish the QR page.

## Database migration order

Review and apply in order:
1. `20261221103700_whatsapp_baileys_automation.sql`
2. `20261221103800_whatsapp_multiserver_lease.sql`
3. `20261221103900_whatsapp_shared_auth_state.sql`

The live database has existing WhatsApp queue/settings objects, so check the current schema and migration history before applying any migration. Do not blindly re-run or manually duplicate schema changes.

## Enable sending only after tests

- First pair a separate WhatsApp test number and verify `/health` reports connected.
- Confirm encrypted auth state persists, restart the bridge, and confirm it reconnects without a new QR.
- Test a primary shutdown and standby takeover only after a second host is configured and the old socket is confirmed stopped.
- Verify a test recipient has explicitly opted in to transactional WhatsApp messages.
- Only after all tests and explicit approval, set `whatsapp_automation_settings.provider='baileys'`, `automation_enabled=true`, `dry_run=false`. Until then keep automation disabled and dry-run enabled.

## Queue

The bridge polls `whatsapp_message_queue` for `queued` rows and sends `message_text`. It uses idempotency keys, per-row status updates and bounded exponential retries. The lease is checked before each batch and renewed periodically. The encrypted shared auth blob makes the session state available to the lease owner. A message interrupted during send may have an uncertain delivery result; do not blindly retry it.

## Endpoints

- `GET /health` — connection/worker health (Basic Auth required).
- `GET /status` — pairing status (Basic Auth required).
- `GET /pair` — private QR page (Basic Auth required). Never share this URL.

## Important limitation

The migration wires pharmacy orders plus nurse, lab, ambulance and doctor booking status events. Each recipient still needs an explicit transactional WhatsApp opt-in, and admin contacts must be configured separately. Other future service types need their own event mappings before they can be enabled.

### Configure an admin recipient

After the migration, add the admin WhatsApp number through the Supabase SQL editor. Keep it disabled until the number is confirmed:

```sql
insert into public.whatsapp_notification_contacts (label, phone_e164, enabled)
values ('Primary Admin', '+91XXXXXXXXXX', false)
on conflict (recipient_role, phone_e164)
do update set label = excluded.label;
```

After confirming the number and pairing, set `enabled = true` for that contact. Never store the bridge access key or Supabase service-role key in this table.
