# MediFinder India — YouPI pilot implementation decision

## Status
Orders are paused by the owner for a planned pilot. This document does not turn the gateway on or approve real-money use.

## Source review result
The YouPI-PG repository's own SECURITY_AUDIT.md says experimental/not approved for real-money production and identifies bank reconciliation, attribution testing, SSRF/network isolation, observer permissions, persistence, and operational controls as unresolved. Its SECURITY_REMEDIATION_REPORT.md describes a different storefront (Fins & Wings), not MediFinder India; its migrations and Supabase RPCs must not be copied or applied to MediFinder.

## Proposed MediFinder integration boundary
- Create a payment-attempt record server-side, linked to a MediFinder order ID, exact amount in paise, currency INR, attempt expiry and status.
- Only server-side code may call the gateway using a server-held key; no API key or webhook secret in HTML/JS, localStorage, or VITE variables.
- Return only a checkout URL and opaque attempt identifier to the customer browser.
- Incoming webhook must be authenticated against raw bytes/signature, delivery IDs deduplicated, attempt/order/amount matched, and treated as an untrusted payment claim rather than proof of settlement.
- Keep the existing UPI QR/UTR review path and COD intact. Do not auto-mark paid, dispatch riders, or release pharmacy orders from a webhook, SMS, notification, redirect, QR scan or UTR.
- Admin must reconcile the credit independently in the intended bank account before manually approving an attempt. Disputed/mismatched/reused UTRs remain pending and flagged.
- Persist attempt and event records in Supabase, use RLS and least-privilege server functions, idempotency, audit trail, and expiry/abandonment handling.

## Hosting reality
The gateway uses Node and SQLite and needs durable storage. Vercel static storefront hosting alone is not the gateway host. The gateway's reviewed deployment template reportedly uses an ephemeral/free SQLite setup without a persistent disk; it must not be deployed as-is. A persistent host and backup/restore test are required before even a limited pilot.

## Immediate next step
Review and test the YouPI source in an isolated environment with synthetic data, check its actual routes and security patches, and design MediFinder-specific server endpoints and Supabase schema. No real banking credentials or observer permissions are to be enabled at this stage.
