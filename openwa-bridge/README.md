# MediFinder India — OpenWA Bridge (separate service)

This directory is a NEW, separate OpenWA deployment. It does not replace or modify the existing `whatsapp-bridge/` Baileys service.

## Important

- OpenWA is an unofficial WhatsApp Web automation project, not the official Meta WhatsApp Business Platform.
- Use only the spare/test WhatsApp number, obtain recipient consent, and avoid bulk/promotional spam. WhatsApp may log out or restrict the number.
- Do not send prescription contents, medicine details, diagnosis, or other sensitive health information in message text.
- Never commit `.env`, QR codes, browser/session data, API keys, Supabase service-role keys, or access tokens.
- The OpenWA API must not be exposed without a strong API key and HTTPS.
- Use a persistent host and persistent disk. A free sleeping service or ephemeral filesystem is not suitable for a dependable 24/7 WhatsApp session.

## Runtime

OpenWA currently requires Node.js 22.21.1 or newer. The Dockerfile uses Node 22 and stores session data under `/data/openwa`. Attach a persistent disk at `/data`.

Set these environment variables in the host dashboard:

- `OPENWA_API_KEY`: a long random secret, not reused anywhere else.
- `PORT`: usually supplied by the host; default 8080.
- `WA_SESSION_DATA_PATH`: `/data/openwa`.

Build from this directory using the included Dockerfile. After deployment, use the service's protected API documentation endpoint at `/api-docs/` to confirm the exact send-message route and request schema before connecting Supabase. Do not guess API payloads.

## Pairing

1. Open the protected OpenWA pairing/API page shown by the deployed service.
2. On the spare-number phone, open WhatsApp → Linked devices → Link a device.
3. Scan the QR code shown on a different screen/device.
4. Confirm the session remains connected after a service restart.

Never share the QR code or API key.

## Supabase integration — next phase

The production integration should be server-to-server:
1. Supabase writes opted-in transactional notifications to a queue.
2. A protected Edge Function/worker reads queued messages.
3. It calls the authenticated OpenWA API using the exact route and schema shown by this deployed OpenWA version's `/api-docs/`.
4. It records sent/failed state, retries safely, and prevents duplicate sends with an idempotency key.

Do not place the OpenWA API key or Supabase service-role key in website JavaScript or Android app code. Deploy and test the bridge before enabling automated notifications.

## Hosting choice

Oracle Cloud Always Free VM is the first option to investigate for a no-monthly-server-cost setup, subject to account verification, capacity and free-tier eligibility. It may ask for a payment card for identity verification and capacity is not guaranteed. A small paid VM with persistent disk is the dependable alternative.

Render's free web services can sleep and do not provide the persistent disk needed for this WhatsApp browser session, so they are not recommended for production OpenWA hosting.
