# YouPI-PG integration review (MediFinder India)

Status: review/test branch only. No live payment processing enabled.

## Scope
- Keep the existing MediFinder India checkout, Supabase schema, and Vercel routes unchanged while reviewing integration.
- Use YouPI-PG only as an isolated experimental checkout service; do not assume its SMS/Gmail observers prove bank settlement.
- Payment claims (QR scan, customer UTR, browser redirect, notification, webhook) must never mark an order paid by themselves.
- Initial payment flow must remain pending verification until a human reconciles the credited amount in the receiving bank account.
- Never expose Supabase service-role keys, YouPI merchant API keys, webhook secrets, admin credentials, or banking credentials in browser code or Git history.

## Proposed staged integration
1. Review YouPI-PG source, security report, deployment guide, observer permissions, and persistence requirements.
2. Deploy an isolated test instance with observers disabled and synthetic/test data only.
3. Build a server-side adapter: create a payment session only after server-side order/amount lookup; use idempotency; pass only a checkout URL/opaque payment reference to the browser.
4. Add a webhook receiver that validates raw-body signature, event freshness, delivery ID, merchant/order/payment reference and amount, deduplicates events, and records an attempt. Webhook cannot authorize fulfillment.
5. Add an authenticated admin reconciliation workflow. Verify bank credit independently and atomically mark verified/rejected with evidence and reason; reject reused UTRs and mismatches.
6. Test amount mismatch, duplicate UTR, webhook replay, retries, expired checkout, lost connectivity, refunds/reversals, and persistence/restore.
7. Only after independent review, discuss live deployment and provider/bank/legal terms.

## Current repository observations
- Existing website is hosted on Vercel and uses Supabase.
- Existing user checkout in `user.js` has a UPI/UTR-based flow and payment mode state. Do not replace it without mapping its existing order creation, admin verification, inventory, prescription, and RLS behavior.
- Vercel is not considered a suitable host for YouPI-PG's long-running SQLite-backed gateway/observer services without persistent storage and a separate worker strategy.
- This branch does not change production checkout behavior, database schema, payment state, or deployment.

## Next review items
- Map existing order payment fields, admin verification rules, relevant Supabase RPC/RLS, and webhook infrastructure.
- Review YouPI-PG API contract and isolate a minimal adapter before implementation.
