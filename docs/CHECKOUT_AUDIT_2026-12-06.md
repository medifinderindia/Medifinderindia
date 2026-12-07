# MediFinder India — Checkout, Cart & FamGateway Repair Audit
Date: 2026-12-06
Repository: medifinderindia/Medifinderindia
Working branch: repair/checkout-cart-payment-20261206

## Latest payment and order fixes
- FamGateway Edge Function `famgateway-checkout` is deployed ACTIVE at version 19.
- FamGateway redirect callback now returns to a lightweight `payment-return.html` handoff page. That page sends the payment draft ID to the still-open User Portal tab through BroadcastChannel / postMessage; it does not force a reload of the original checkout tab.
- The UPI app launch path starts the 3-second secure status poll before opening the selected UPI app. Android app selection uses the matching package intent; iOS uses the UPI URI. If an app deep link cannot be handed off, the checkout displays the secure hosted checkout / QR fallback.
- Hosted FamGateway checkout opens separately from the original User Portal. The return handoff wakes the existing checkout tab, which checks the authenticated Edge Function status endpoint.
- A redirect is never treated as proof of payment. The backend uses FamGateway's public status signal followed by authenticated `verify-order.php` verification (matching gateway order ID, exact amount and bank UTR), or validates the signed webhook HMAC-SHA256 over the raw request body using the FamGateway API key. Only a verified payment can reach `finalize_gateway_draft`.
- Webhook and polling retries are safe against duplicate order creation because the SQL finalizer locks the payment draft and returns an existing finalized state.
- Aligned the online checkout delivery fee with the exact distance/subtotal fee table enforced by the SQL finalizer. A client-only Shiprocket quote can no longer override the customer bill and cause a verified payment to fail order finalization.
- The success UI has an in-memory duplicate-completion guard. It clears the correct cart state, navigates to Orders, and refreshes the Supabase order list after navigation. `refreshOrdersFromServer()` now refreshes the cache even if the Orders list DOM has not mounted yet, and it logs fetch errors instead of silently hiding them.
- Added SQL migration `202612060007_add_gateway_order_item_images.sql`: newly finalized online orders store product image URLs in both `orders.items` and `order_items`, and set `orders.items_img` for the order card.
- Added SQL migration `202612060008_backfill_existing_online_order_images.sql`: backfilled missing product image URLs for existing recent online orders.
- Verified database result after backfill: the 2 online orders in the last 30 days both have `orders.items_img`; both corresponding `order_items` rows have product image URLs.
- `user.js` and `user.min.js` were updated together. The return handoff page is tracked as `payment-return.html`.

## Confirmed backend safeguards
- `finalize_gateway_draft` requires a verified draft and a valid bank UTR.
- It rechecks current medicine prices, stock, coupon eligibility, Tablet Coin balance, fee rules, computed total and exact gateway amount before order creation.
- It writes the parent order and item rows, decrements stock, applies coupon usage and coin deduction in one database transaction.
- Cart data is user-scoped with RLS and authenticated cart RPCs.
- The FamGateway API key remains in Supabase Edge Function secrets; no secret was placed in browser code.

## FamGateway documentation alignment
- Create order supports `redirect_url` and `webhook_url`.
- The webhook uses `X-FamGateway-Signature`, HMAC-SHA256 over the raw JSON body, with the merchant API key as the signing secret.
- The webhook payload includes `event=payment.success`, `order_id`, `amount` / `payable_amount`, and `utr`.
- Official references: https://famgateway.in/docs/api-reference.php and https://famgateway.in/docs/webhooks.php

## Existing checkout / cart work in this branch
- Three-step checkout; patient selection is retained in FamGateway drafts and attached to the finalized order after authenticated patient ownership validation.
- Buy Now uses a separate checkout snapshot and preserves the existing cart.
- User cart persistence is scoped to the signed-in account.
- Saved address Edit / Delete / Set Default and validation changes are included.
- COD uses the atomic authenticated `create_customer_cod_order_v2` RPC with retry protection.

## Not yet proven / release blockers
- No real customer payment or real UPI transfer was initiated in this work.
- The FamGateway webhook signature, provider callback and UPI deep-link return have not been tested with a live FamGateway transaction on a real Android/iOS device.
- The new Vercel preview for the latest commits must finish deployment and be exercised on mobile before merge.
- Must test pending, success, expired, failed, duplicate webhook, duplicate polling, return-tab handoff, order visibility in user and merchant portals, cart restoration, COD, coupons, coins, delivery speed, and image rendering.
- Do not merge or deploy production until those tests pass.
- Existing project-wide Supabase advisor finding on `merchants_public` remains outside this checkout patch and was not changed.

## Current status
- Supabase project is active.
- FamGateway Edge Function version 19 is ACTIVE.
- Additive image persistence and backfill migrations were applied successfully.
- Production deployment has not been started.
