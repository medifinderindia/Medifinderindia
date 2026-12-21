# MediFinder India — WhatsApp bridge (unofficial)

This is an optional self-hosted WhatsApp Web bridge using Baileys. It is **not** an official WhatsApp Business API and may be blocked or logged out by WhatsApp. Use a separate test number, not the primary business number.

## Safety defaults

- Database automation must remain disabled and dry-run enabled until pairing and consent setup are complete.
- Customer, merchant and rider messages are queued only when the matching phone has a transactional/all opt-in in `whatsapp_opt_ins`.
- Admin numbers are disabled until manually enabled in `whatsapp_notification_contacts`.
- Message bodies intentionally omit medicine names, prescriptions and diagnosis details.
- Service-role key and bridge key are server-only secrets. Never put them in HTML or GitHub.
- The Supabase lease allows only one bridge worker to own the WhatsApp session. Set a unique `BRIDGE_SERVER_ID` per host.
- Baileys auth files still live in local `WA_AUTH_DIR`; a standby host cannot reuse the paired session yet. Do not deploy a second host for automatic failover until shared durable auth persistence is implemented and tested.

## Deploy

Deploy this folder as a persistent Node 20 service (Docker or Node service). Free hosts may sleep, lose disk state or terminate long-running sockets; therefore "free and always online" is not guaranteed. Termux on a spare Android phone can run it, but the phone, network and battery optimization must stay active.

Set environment variables from `.env.example` in the host dashboard, including a unique `BRIDGE_SERVER_ID`. Do not commit `.env` or `.wa-auth`.

1. Review and apply both migrations `supabase/migrations/202612210001_whatsapp_baileys_automation.sql` and `supabase/migrations/202612210002_whatsapp_multiserver_lease.sql` against the live project schema.
2. Deploy this service and open the protected `/pair (use browser Basic Auth with username admin and the bridge key as password)` URL.
3. On the spare phone, open WhatsApp → Linked devices → Link a device and scan the QR.
4. Confirm `/health (authenticate with browser Basic Auth)` reports connected.
5. Customers and signed-in partners can manage transactional consent at `https://medifinderindia.com/whatsapp-preferences.html` (also linked from the customer settings page). Configure admin contact rows separately.
6. Only after testing, set `whatsapp_automation_settings.provider='baileys'`, `automation_enabled=true`, `dry_run=false`.

## Queue

The bridge polls `whatsapp_message_queue` for `queued` rows and sends `message_text`. It uses idempotency keys, per-row status updates and bounded exponential retries. The lease is checked before each batch and renewed periodically. Queue claiming also uses a status transition, but the lease does not make local Baileys auth state portable between hosts. Until shared auth storage is available, run only one host.

## Endpoints

- `GET /health (authenticate with browser Basic Auth)` — connection/worker health.
- `GET /status (authenticate with browser Basic Auth)` — pairing status.
- `GET /pair (authenticate with browser Basic Auth)` — private QR page. Never share this URL.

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
