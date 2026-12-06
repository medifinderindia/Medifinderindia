# MediFinder India — Checkout / Cart / Payment Audit
Date: 2026-12-06
Repository: medifinderindia/Medifinderindia
Audit base: main @ 21a0d64b918dd125320a5587df2e1ad6c2f9377b
Working branch: repair/checkout-cart-payment-20261206

## Scope inspected
- `user.html`, `user.js`, `user.min.js`, `user.css`, `user.min.css`
- Existing cart/checkout, Buy Now, address, patient, coupon, coins, COD and FamGateway code paths
- Supabase project status, public table schemas, RLS policies, RPC definitions, deployed Edge Functions and migration history
- Vercel Git-linked project context
- FamGateway official API and webhook documentation

## Confirmed existing functionality
- The current user portal loads `user.min.js` and `user.min.css`; cache-busting query strings are present.
- A three-step cart checkout stepper already exists.
- Buy Now uses a separate `mf_buy_now_checkout` snapshot and does not call `addToCart()`; the original cart is restored on cancellation/failure and after successful completion.
- FamGateway Edge Function `famgateway-checkout` is ACTIVE (deployed version 17).
- FamGateway API credentials are read from Supabase Edge Function secrets, not frontend code.
- FamGateway webhook HMAC-SHA256 verification uses the configured API key as the signing secret, consistent with FamGateway's current documentation.
- FamGateway status polling performs an authenticated server-to-server `verify-order.php` check before the SQL finalizer is called.
- `finalize_gateway_draft` is an atomic, service-role-only finalizer that checks verified UTR, current medicine prices, stock, coupon/coin eligibility, fee rules and gateway amount before creating the order and order items.
- User addresses and patients have Supabase tables and RLS policies. Orders and order items also have existing policies and triggers.
- Vercel project `medifinderindia` is linked to this GitHub repository.

## Confirmed defects / risks
1. **COD order path is not using the existing atomic checkout RPC.** `processFinalOrderPayload()` inserts into `orders`, then inserts `order_items`, updates coupon/coins, and decrements stock in separate client-side operations. A partial failure can leave an incomplete order; concurrent submissions can duplicate orders or race stock.
2. **COD client order data is trusted too much.** The frontend assembles order totals and inserts them directly. The existing `create_customer_cod_order` RPC already performs auth checks, idempotency, row locks, current price/stock checks, order+items insertion and stock decrement, but the current UI path does not call it.
3. **Cart persistence is browser-local only.** `addToCart()` writes to `localStorage.medi_cart`; the current database has no cart-items table. Refresh is supported on the same browser, but this is not server-synced or isolated per account/device.
4. **Online order patient details are omitted.** The FamGateway checkout payload and `finalize_gateway_draft` insert do not include the selected patient, so the online order loses the checkout patient selection.
5. **Delivery availability fails open.** `checkPincodeServiceability()` returns `available: true` if Supabase is unavailable or errors. It checks only approved status, not `svc_30min`, `svc_sameday` or live delivery capacity.
6. **Current service-zone data is sparse.** Only PINs 733121 and 733140 are active in `service_zones`; the delivery-capacity table currently has zero rows. 733121 has 30-minute service disabled. The current UI does not respect that flag.
7. **Delivery fees are not consistently authoritative.** Frontend fee tiers are hard-coded; standard delivery may override the tier with a Shiprocket quote, while the online SQL finalizer accepts only a fixed set of fee combinations. A differing Shiprocket rate can cause a verified payment to fail order finalization. COD's existing atomic RPC currently derives only the service-zone base fee and does not accept the complete checkout fee/coupon/coin breakdown.
8. **Address save can report success before persistence.** It writes localStorage and shows “saved” before the Supabase insert/update finishes; phone validation accepts any value of at least 10 characters instead of exactly 10 digits, and PIN validation checks length but not numeric format.
9. **Checkout address controls are incomplete in the cart view.** Saved-address selection exists, but edit/delete/set-default actions are not exposed alongside the checkout address list.
10. **Patient selection is persisted locally for the current cart, while patient records are loaded from Supabase.** Online finalization does not preserve that selection.
11. **The current payment UI has legacy manual-UPI handlers in the JavaScript.** The active FamGateway path is separate and the legacy completion handler is blocked from creating an ONLINE order, but the duplicate legacy code should be removed or made unreachable after full call-site audit.

## Security observations
- `gateway_payment_drafts` has RLS enabled and no direct public policies.
- `finalize_gateway_draft` and `gateway_mark_order_paid` are executable only by postgres/service_role, not anon/authenticated.
- The FamGateway Edge Function has `verify_jwt=false` at the platform layer but validates the bearer token with `auth.getUser()` for user actions; the webhook action independently validates HMAC over the raw request body.
- No API key or secret values were read or copied during this audit.

## Changes implemented on the repair branch and Supabase project
- Added checkout saved-address Edit / Delete / Set as Default controls and Home / Work / Other address labels.
- Address saving now waits for the Supabase insert/update result before reporting success; it validates an Indian 10-digit mobile number and a six-digit PIN, and shows a loading state.
- Delivery capability checks now fail closed when the database check fails and require current cart stock verification before Standard / Same Day / 30-minute options are shown as available. Updated the capability RPC to recognize the same `active` / `approved` inventory statuses as the order finalizers.
- Step 1 Continue rechecks the saved address PIN and stock/serviceability before moving to Step 2.
- Added a front-end in-flight guard so rapid repeated Place Order taps cannot run the order-creation flow concurrently.
- FamGateway checkout payload now includes the selected patient; the Edge Function validates that patient belongs to the authenticated user before saving the payment draft.
- Added nullable `orders.patient_id` and `orders.patient_name` columns plus a database trigger that attaches the authenticated, verified draft patient to the order during online order finalization.
- Deployed `famgateway-checkout` Edge Function version 18 (ACTIVE); secrets remain server-side and the webhook signature / server-side payment verification flow is retained.
- Kept `user.js` and `user.min.js` byte-identical, and `user.css` and `user.min.css` byte-identical. Updated HTML cache-busting token.

## Work still required
- Added `user_cart_items` with RLS and authenticated `get_customer_cart` / `sync_customer_cart` RPCs. The portal now hydrates the signed-in user's server cart and syncs add, quantity, remove, clear and successful checkout actions; Buy Now continues to preserve the original server cart.
- Align front-end and backend fee quotes with actual service-zone configuration and delivery capacity; do not invent rates.
- Route COD through an atomic, idempotent backend operation that preserves coupon, Tablet Coins, patient and delivery-fee data.
- Preserve patient data in FamGateway drafts and finalized orders.
- Harden address persistence and add checkout address actions.
- Decide whether to add a user-scoped server cart table or explicitly scope browser cart storage per authenticated user.
- Keep source and minified JS/CSS synchronized and bump cache versions.
- Add the deployed FamGateway Edge Function source and required SQL migrations to repository version control if they are not already tracked.
- Route COD through a suitable atomic backend flow that preserves delivery fees, coupons, Tablet Coins and patient ID (the existing COD RPC is atomic for stock/order/items but does not yet support the complete current checkout fee/discount breakdown).
- Run functional tests for COD, Buy Now, cart, address/patient, coupons/coins, payment pending/success/failure, duplicate submissions and order visibility.
- Deploy a preview first; production deployment only after the preview and backend checks pass.

## Test status
No live payment, COD order, stock mutation or coupon redemption was performed. The user-scoped cart table and RPCs were added and are permission-restricted to authenticated users. Additive database migrations were applied and `famgateway-checkout` version 18 is ACTIVE. Vercel preview deployment is READY; production has not been deployed.
