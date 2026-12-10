# MediFinder India — Internal Admin Security & Privacy SOP
Version: MF-ADMIN-SOP-2026-12-10-v1
Status: Internal operational draft — not a public customer policy.

## 1. Purpose and scope
This SOP applies to owners, administrators, support staff, reviewers and contractors who can access MediFinder production systems, customer records, merchant/rider KYC, healthcare/service records, payments or analytics.

## 2. Least-privilege access
- Give each person an individual account; never share admin credentials.
- Grant only the minimum role and data access needed for the assigned task.
- Use MFA where the provider supports it; remove access immediately when a person leaves or changes role.
- Do not use customer/rider/merchant accounts to perform admin work.
- Review privileged access regularly and after any incident.

## 3. Sensitive records
- Treat prescriptions, health information, patient details, identity/KYC documents, bank details, live location and complaint evidence as restricted.
- Open or download a document only for a defined support, verification, safety, payment or legal task.
- Do not copy sensitive data to personal email, messaging apps, unapproved drives or local devices.
- Share only the minimum necessary information with an authorised recipient.
- Never expose Supabase service-role keys, gateway secrets, database credentials or private Storage URLs in browser code, screenshots, logs or support replies.

## 4. KYC and document review
- Verify the applicant and document purpose; check legibility, validity and consistency.
- Use private Storage objects and short-lived signed links where supported.
- Do not make KYC buckets public for convenience.
- Record the review outcome, reviewer, time and reason; do not silently overwrite a prior decision.
- Escalate suspected forgery, identity theft or document exposure.

## 5. Orders, payments and settlements
- Confirm payment status using server-side gateway verification, not client redirects or screenshots alone.
- Do not manually mark an order paid without the approved verification/reconciliation process.
- Keep COD collection and merchant/rider settlement tied to the correct order and verified delivery status.
- Record adjustments, refunds, reversals and disputes with an auditable reason.
- Never ask users for OTPs, UPI PINs, passwords or full card credentials.

## 6. Healthcare and patient safety
- Do not provide diagnosis, prescription or clinical advice unless separately qualified and authorised.
- Route clinical questions to the licensed provider/pharmacy/laboratory or treating professional.
- Escalate patient safety concerns and emergencies immediately; do not delay emergency services for platform procedures.
- Access patient data only to fulfil the assigned task or investigate a legitimate safety issue.

## 7. Security and incident response
- Report suspected account compromise, data breach, lost device, exposed key, unauthorised export or payment fraud immediately to the designated technical owner.
- Preserve relevant logs and timestamps; do not delete evidence or make public statements before an authorised review.
- Contain access where safe, rotate exposed credentials, assess affected records and document remediation.
- Notify affected persons and authorities where required by applicable law and approved incident process.

## 8. Retention, deletion and exports
- Follow an approved retention schedule; do not retain data “just in case”.
- Honour verified correction/deletion requests unless a lawful retention ground or legal hold applies.
- Keep exports encrypted, access-controlled, time-limited and deleted when no longer needed.
- Do not use production personal data in development, demos or test fixtures.

## 9. Vendor and analytics controls
- Use only approved service providers and documented integrations.
- Review data categories, access, retention, breach terms and security commitments before enabling a vendor.
- Respect analytics consent settings; do not enable advertising or profiling tags outside the approved consent design.
- Never upload personal or health data to ad platforms or audience lists without a documented lawful basis and approval.

## 10. Enforcement and review
Violations may result in access suspension, investigation, retraining or termination of access/engagement, subject to applicable law and fair process. Review this SOP whenever the portal, database, payment gateway, storage, vendor or applicable legal requirements materially change.

## 11. Open implementation checks before production
- Confirm named owner and backup for security incidents.
- Confirm role matrix and MFA for every admin account.
- Confirm audit logs for KYC reads/downloads, order status changes, refunds and payout adjustments.
- Confirm retention/deletion schedule and backup expiry.
- Confirm gateway webhook signature and amount/order verification.
- Confirm private Storage policies and signed URL expiry.
- Confirm DPDP Act/Rules commencement dates and current obligations with Indian counsel.
