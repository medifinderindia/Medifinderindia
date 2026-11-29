# YouPI-PG V2 hosting & deployment runbook (experimental pilot)

## Status and warning
YOUPI PG V2 upstream describes itself as an experimental research project, not certified, audited, or production-ready. Do not enable production/customer-critical payments on this system. This runbook is for isolated, controlled evaluation only and does not imply that deployment or live payments have been completed.

## Hosting requirements
- A host that supports a persistent Node.js process (Node 24 LTS; minimum upstream Node 22.13+).
- Persistent disk/volume for SQLite database and application data. Do not deploy on a stateless serverless runtime.
- HTTPS, protected admin access, logs, backups, restore testing, rate limits, and a security review.
- Review upstream deployment instructions and all scripts before running. The upstream project has no Dockerfile/docker-compose at the time its README was reviewed.

## Deployment outline (host dashboard required)
1. Create an isolated hosting service from the upstream `youpi-pg/YouPI-PG` repository; avoid deploying it inside the MediFinder storefront repository.
2. Select Node 24 LTS and configure the documented start command only after reviewing the current upstream package scripts.
3. Attach persistent storage and ensure SQLite/data directories are mounted on it. Confirm restart/backup/restore behavior before proceeding.
4. Configure environment values using the upstream `.env.example` and `docs/CONFIGURATION.md` as the source of truth. Never copy secrets into GitHub, chat, or frontend files.
5. Do not activate Gmail/SMS/Android bank-observer integrations during initial setup. They involve sensitive banking notifications and permissions.
6. Restrict admin/control-center access; use HTTPS and strong unique credentials. Disable or remove any service ports not needed for the controlled pilot, using the upstream supported configuration.
7. Review logs for secret or personal-data leakage. Back up the persistent database securely.
8. Validate with test data and isolated low-value test transactions only after checking bank account terms and upstream safety guidance. Do not fulfill MediFinder orders from observed alerts, browser callbacks, or screenshots.

## MediFinder integration gates
- Gateway host URL and API contract must be verified from a deployed instance.
- Receiving UPI VPA provided by owner: `medifinderindia@axl`; not yet verified/configured on the gateway.
- Merchant key and webhook secret must be generated/configured on the gateway host and stored only as server-side secrets.
- The gateway's experimental observation result is not authoritative settlement. Bank statement reconciliation remains mandatory.
- Test duplicate payment, wrong amount, timeout, retry, delayed alerts, webhook replay, and refund paths.
- Keep the draft integration disabled and do not merge/deploy to MediFinder production until independent review and the owner's explicit approval.

## Manual deployment limitations
The host dashboard, account creation, billing choice, and service deployment require the account owner to authorize/complete those actions. This repository runbook cannot deploy or provision a third-party hosting account by itself.
