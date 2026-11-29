# MediFinder India YouPI-PG Server Setup (Private Configuration)

## Receiving account configuration
- Merchant receiving UPI VPA (operator-provided): `medifinderindia@axl`
- Business display name: MediFinder India
- Currency: INR
- This VPA is deployment configuration, not a frontend value or repository secret. Configure it in the YouPI-PG Merchant Admin Settings / Receiving UPI VPA on the private gateway instance.
- Do not publish bank alerts, OTPs, credentials, merchant keys, webhook secrets, or account screenshots in the repository.

## Hosting prerequisites
YouPI-PG V2 requires a Node.js 22.13+ host and multiple services (control center, API, checkout portal, merchant admin, observers). It uses SQLite persistence and is not a Vercel-only static deployment. Configure the private host and test durability/backups before use.

## Required deployment settings / steps
1. Deploy the YouPI-PG upstream project on a private Node.js host that supports persistent storage and processes.
2. Configure environment variables and strong secrets according to upstream documentation.
3. Open the private Merchant Admin panel over HTTPS and configure Business Name and Receiving UPI VPA.
4. Confirm the generated QR displays the expected payee and amount; make a small controlled test and check bank receipt.
5. Configure webhook signing and idempotent handling. Observed alerts are not bank settlement; reconciliation must be operator-verified.
6. Keep MediFinder checkout gateway option disabled until endpoint, public merchant key, API contract and security checks are verified.

## Explicit safety boundary
This configuration document does not itself deploy the gateway, provision a hosting account, configure gateway admin, or authorize real payments. Experimental software; verify bank/business terms and applicable legal requirements before real customers use it.
