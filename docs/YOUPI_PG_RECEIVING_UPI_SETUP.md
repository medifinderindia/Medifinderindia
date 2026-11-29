# MediFinder India — Receiving UPI setup

## Receiving address for the pilot
- UPI VPA supplied by the owner: `medifinderindia@axl`
- Display/payee label: MediFinder India (confirm the bank account's actual registered payee name before publishing it)
- Currency: INR

## Important
This file documents the intended receiving address only. It does not configure the YouPI-PG server or verify ownership of the UPI address. Do not treat it as proof that payments are live.

## Add it in the gateway configuration
1. Deploy and access the YouPI-PG admin/configuration panel on the host.
2. Locate its supported receiving-account or MANUAL_UPI configuration field (verify the exact field name in the deployed version's documentation/source).
3. Set the receiving VPA to `medifinderindia@axl` and the payee label to the verified account-holder name.
4. Save the setting using the host's private configuration interface; do not put bank credentials, merchant secrets, or private keys into this repository or frontend.
5. Make a small test payment from a separate account and confirm the actual credit in the bank/UPI app. Reconcile using the bank-confirmed UTR/reference before marking an order paid.

## Not yet completed
- Gateway host deployment and server URL
- Verified gateway-specific receiving-account configuration field
- Merchant API credentials and webhook secret
- End-to-end test and settlement verification
- Production activation
