# PayPower UPI Integration

## Intended payment routing
- UPI app / hosted UPI checkout: PayPower.
- Dynamic QR payment: existing FamGateway integration only.
- Cash on Delivery: unchanged.

## Server-side flow
1. Authenticated customer creates a payment draft through `powerpay-checkout?action=draft`.
2. Edge Function validates customer, cart payload, patient ownership and amount, then creates a PayPower hosted checkout order using server-only secrets.
3. PayPower returns a provider order ID, hosted checkout URL, base amount and exact provider amount. The exact amount is stored in the draft's `checkout_payload.powerpay` metadata; `gateway_amount` remains the MediFinder base amount so the existing order finalizer validates the customer bill correctly.
4. The customer completes UPI payment on PayPower's hosted page.
5. The client polls `powerpay-checkout?action=status`; the Edge Function queries PayPower server-to-server and checks order ID, base amount, exact provider amount, merchant account and UTR before marking the draft verified.
6. Only the existing `finalize_gateway_draft` RPC creates the order and updates stock/coins/coupon usage.

## Required Supabase Edge Function Secrets
- `POWERPAY_API_KEY`
- `POWERPAY_SECRET_KEY`
- `POWERPAY_MERCHANT_PHONE` (registered 10-digit merchant phone)
- Existing Supabase URL, anon key and service-role key secrets used by the current FamGateway function.

Never place provider credentials in browser JavaScript.

## Important provider behavior
PayPower's documented integration is hosted checkout. The customer chooses an available UPI app on the PayPower checkout page; this integration does not claim to launch a specific UPI app directly from MediFinder. Provider-specific fractional paise are recorded separately from MediFinder's base order amount and must match the server-side status response.

## Verification checklist before production deployment
- Confirm all three PayPower secrets are present and correctly named in Supabase.
- Confirm PayPower API + QR testing plan is active and merchant KYC is verified.
- Use a low-value test order and confirm the hosted checkout opens.
- Confirm PayPower status API returns SUCCESS, matching order ID, base amount, exact amount and UTR.
- Confirm exactly one MediFinder order is created, stock is deducted once, cart is cleared once, and the user is redirected to Orders.
- Test FAILED, PENDING, expired, duplicate polling and browser-return cases.
- Confirm FamGateway QR and COD continue working.

## Deployment status
This branch contains the implementation for review. The active Supabase Edge Function has not been replaced and no live payment has been attempted. Do not deploy until code review and a successful sandbox/testing-plan transaction.
