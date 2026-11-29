# YouPI webhook handling — security notes

The Supabase table `youpi_webhook_events` has been provisioned for secure event intake and audit tracking. It is not yet wired to an HTTP webhook function.

## Required handler behavior before enabling
- Read raw request bytes before JSON parsing.
- Verify the documented HMAC SHA-256 signature against the raw bytes with constant-time comparison; reject missing or invalid signatures.
- Never trust event-provided amounts or order ownership without comparing them with the server-stored payment attempt.
- Store events idempotently (unique event_id); duplicate deliveries must not trigger repeated actions.
- Treat gateway success/redirect/observed-SMS signals as non-settlement. Only independent, authorized reconciliation can mark an order paid.
- Never change order fulfillment state from webhook intake alone.
- Do not expose service-role keys or webhook secrets to browser code.
- Keep unverified/unknown events in manual review and avoid logging secrets.

## Table
`youpi_webhook_events` stores event ID, payment/order IDs, type, signature validity, payload, processing state and timestamps. RLS is enabled; access is restricted to the service role.

## Enablement gate
Do not deploy/enable webhook intake until the exact YouPI signature contract, raw-body format, event ID semantics and test vectors are verified from the deployed gateway source/configuration.
