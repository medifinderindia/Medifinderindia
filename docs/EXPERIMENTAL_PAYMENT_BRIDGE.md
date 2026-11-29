# Experimental Supabase payment-intent bridge (not a payment gateway)

This is an experimental backend ledger and signed-observer endpoint. It does **not** collect UPI payments, talk to banks/NPCI, or prove payment/settlement. Do not mark orders Paid based on a UPI deep link, QR, user click, or entered UTR.

Supabase project: rnpbglinkpsikeszcjcl
Edge Function: `youpi-payment-intents`

## Routes
- `POST /create`: server-only, Bearer `YOUPI_CREATE_SECRET`; accepts `order_id`, `amount_paise`, optional `receiving_vpa`, `expires_at`, `metadata`; returns one-time status token. Never expose this secret in browser code.
- `GET /status?order=<order_id>&token=<token>`: read-only status; token is required and stored as SHA-256 hash.
- `POST /verify`: requires `x-youpi-timestamp` and `x-youpi-signature`; signature is HMAC-SHA256 over `timestamp.body`; 5-minute timestamp tolerance. This is only safe when an independent trusted observer has the HMAC secret and sends authentic payment evidence. Currently no such observer is configured.

## Server secrets still required
Set `YOUPI_CREATE_SECRET` and `YOUPI_OBSERVER_HMAC_SECRET` in Supabase Edge Function secrets. Do not share either in chat, frontend files, GitHub, or screenshots. No secrets are currently configured.

## Website integration safety
The existing public checkout UI contains a user-operated “Payment Completed” action and a UTR input. These are not reliable verification. Do not connect that action to order status `paid`. A safe integration must create the intent on a server-side trusted path, initiate payment through a licensed/acquiring provider, then receive and verify provider webhook signature and reconcile amount/order/reference before marking Paid. Until a provider/observer exists, orders must remain pending/manual-review.

## Receiving UPI
The UPI handle `medifinderindia@axl` is user-provided and has not been verified or connected to an acquirer. A QR or UPI URI alone is not automated confirmation.


## Website checkout safety update (Part 5)

On 2026-11-29, the manual UPI confirmation buttons on `home.html` and `user.html` were disabled and replaced with a warning. This is a temporary safety measure: a user-click/UTR submission must not be treated as confirmed settlement. No live gateway has been connected yet. Keep alternative payment methods (if present) subject to their existing verified flow; verify actual site behavior after deployment.
