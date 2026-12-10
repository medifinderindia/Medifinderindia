# MediFinder India — Central Checkout & Partner COD Ledger

## Payment routes

| Business flow | Customer / partner payment method | Authoritative records |
|---|---|---|
| Medicine order | COD or FamGateway | `orders`, `gateway_payment_drafts` |
| Lab booking | COD or FamGateway | `lab_bookings`, `service_payment_drafts` |
| Nurse booking | COD or FamGateway | `nurse_bookings`, `service_payment_drafts` |
| Ambulance booking | COD or FamGateway | `ambulance_bookings`, `service_payment_drafts` |
| Merchant featured promotion | FamGateway | `featured_promotion_payments` |
| Merchant banner promotion | FamGateway | `sponsored_banner_ads` |
| Rider collects COD for an order | Cash from customer, then remits to MediFinder | `partner_cod_remittances` |
| Nurse collects COD for a booking | Cash from customer, then remits to MediFinder | `partner_cod_remittances` |
| Ambulance partner collects COD | Cash from customer, then remits to MediFinder | `partner_cod_remittances` |
| Lab/sample collector collects COD | Cash from customer, then remits to MediFinder | `partner_cod_remittances` |

The last four are **company receivables**, not partner earnings. The partner records a collection only after the source booking is completed. The database trigger re-checks the assigned partner, COD method, completion state and exact amount from the source booking; the partner cannot choose a different amount or another partner's booking.

## COD remittance lifecycle

1. Partner completes a COD order/booking and records the cash collection.
2. The row is created with `remittance_status = due`. This is money held by the partner and owed to MediFinder India.
3. Partner transfers the amount to MediFinder and submits the bank/UPI transaction reference.
4. The row becomes `submitted`; it is still not counted as received by MediFinder.
5. Admin checks the actual bank/UPI statement and marks it `verified` or `rejected`.
6. Only `verified` remittances count as received by MediFinder.

The partner portal COD panel shows due, submitted and verified totals. It does not perform an automatic bank transfer. Admin verification is a manual bank reconciliation step.

## FamGateway handling

- Medicine order checkouts remain on the existing `famgateway-checkout` flow.
- Lab, nurse and ambulance service checkouts use `service-famgateway`.
- Nurse COD is enabled in the source function.
- Ambulance COD and FamGateway use the existing server-side `quote_customer_ambulance` database quote, which checks verified fare configuration and an available nearby driver. No client-supplied price is trusted.
- Featured promotion and banner promotion payment records remain separate because they activate different products, but appear in the same Admin finance view.
- PowerPay / legacy UPI routes are not introduced by this change.

## Admin finance view

The Finance section adds:
- FamGateway payment attempts from medicine, service, featured promotion and banner promotion sources.
- Partner COD collections grouped by rider, nurse, ambulance and lab.
- Verify/reject actions for partner remittances. The database admin guard remains authoritative.
- Verified gateway and remittance totals; submitted COD is not counted as received.

Existing manual UTR verification queue and refund/settlement sections are retained.

## Deployment and activation checklist

This branch is deliberately **not deployed** and no production Supabase migration or Edge Function has been applied.

Before production activation:
1. Review and apply `202612100004_partner_cod_remittance_ledger.sql` to the intended Supabase project.
2. Deploy the updated `service-famgateway` Edge Function source and verify its existing FamGateway secrets/webhook URL remain correct.
3. Configure and verify ambulance rate cards first; then test each service with a non-production/test booking: COD and FamGateway, amount mismatch, failed/pending gateway status, duplicate callback and booking finalization retry.
4. Test each partner portal's COD completion, duplicate collection protection, remittance reference submission, and Admin verify/reject.
5. Test the medicine order FamGateway/COD and both merchant promotion payment routes without making a real payment.
6. Confirm the Admin Finance view only marks remittances received after bank reconciliation.

Do not count the dashboard as a bank statement. Gateway and partner records must be reconciled with the actual FamGateway and bank/UPI settlement statements before accounting close.
