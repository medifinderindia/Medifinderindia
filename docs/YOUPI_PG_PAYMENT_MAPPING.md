# YouPI-PG Integration Mapping (Review Only)

## Existing checkout observations
- The current customer checkout offers COD and manual UPI / UPI QR options.
- The checkout asks customers to enter a 12-digit UTR/reference after making a payment.
- Existing UI copy says the admin verifies the payment before order acceptance.
- Order receipt and rider-facing code refer to fields such as `payment_mode`, `payment_status`, and `payment_utr`; the rider code comments indicate `payment_method` may remain `cod` while `payment_mode` is the actual display source.

## Integration boundary
Do not replace existing checkout, COD, prescription flow, coupons, delivery fees, order creation, or admin verification in this phase. Do not add any browser-side gateway secret.

## Proposed adapter contract (not implemented)
1. Create payment session server-side, with a unique order/payment attempt ID and amount in paise.
2. Persist a pending payment attempt before redirect/QR presentation.
3. Accept webhook events only after validating gateway authenticity (signature/secret and replay/idempotency safeguards), matching order ID, currency and amount.
4. Record webhook evidence as a pending reconciliation signal only. It must not automatically fulfill an order.
5. Admin reconciliation must independently verify bank credit and match order, amount and reference; reject mismatches and reused references.
6. Keep COD and existing manual UPI/UTR flow available until a tested, approved migration is explicitly chosen.

## Deployment and risk notes
- YouPI-PG is experimental and is not established as an RBI/NPCI-authorized payment gateway.
- Do not assume Vercel serverless functions can host persistent gateway/observer processes or SQLite reliably.
- No production payment flow, secrets, Supabase schema, or main-branch code has been changed by this review.
- Before test integration, inspect gateway source, runtime requirements, persistence, webhook security, and license; then isolate a sandbox deployment.
