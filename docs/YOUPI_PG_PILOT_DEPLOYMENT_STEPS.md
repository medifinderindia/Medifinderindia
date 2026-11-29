# MediFinder India — YouPI-PG Integration Next Steps (Mobile-only)

Status: planning and sandbox only. No live checkout changes.

## Recommended architecture
- Keep MediFinder India frontend on Vercel.
- Run YouPI-PG payment API on a persistent server host; avoid ephemeral serverless execution for SQLite or observers.
- Prefer MANUAL_UPI for an initial pilot, with customer-entered UTR and manual bank reconciliation. Disable SMS/Gmail observers initially.
- MediFinder backend must create payment sessions using server-only merchant credentials. Do not expose API keys or webhook secrets in HTML/JS.
- The amount and order ID must be taken from a trusted order record, not client-supplied values.
- Checkout success/return URL is not proof of payment. Orders remain pending verification until bank-credit reconciliation and authorized review.
- Store attempts, webhook event IDs, and UTRs with idempotency/deduplication constraints; validate signature and event/session/amount/merchant association.
- Provide cancellation/expiry/retry handling and reconciliation for late payments.

## Pilot sequence
1. Deploy gateway on a persistent host using a test merchant and test data.
2. Set secrets only in host secret settings: merchant API key, webhook secret, JWT/admin secret, encryption key, Supabase service-role (only if a trusted integration requires it).
3. Restrict HTTPS origins and return URL allowlists to MediFinder domains.
4. Verify gateway tests/build, dependency audit, backups, logs, rate limits and request limits.
5. Add a MediFinder server-side adapter or Edge Function; never call the gateway with privileged keys from the browser.
6. Create a test order and payment attempt; test duplicate UTR, wrong amount, duplicate webhook, timeout, rejection and retry.
7. Run a limited pilot only after manual bank reconciliation and security review.
8. Do not merge into main or enable production payments until tests pass and a rollback plan exists.

## Mobile-only workflow
Use GitHub mobile/browser to review and edit the draft PR branch. Use host dashboards in mobile browser. No credentials or banking screenshots should be pasted into chat or committed.

## Scope protection
Existing COD, manual UPI/QR, order lifecycle, prescription workflow, OTP, admin verification, and merchant/rider features must remain untouched until an integration test proves compatibility.
