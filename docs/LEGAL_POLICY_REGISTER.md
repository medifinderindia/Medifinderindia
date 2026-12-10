# MediFinder India — Legal & Policy Register
Version: MF-LEGAL-REGISTER-2026-12-10-v1
Owner: MediFinder India project owner
Status: Working register; not a legal opinion or certification.

## Public policy inventory
| Area | Current page | Coverage |
|---|---|---|
| Customer/platform | `terms.html` | Platform role, customer use, partner responsibilities, orders, payments, delivery, returns, liability and disputes |
| Privacy | `privacy.html` | Account, location, prescription/health-related data, sharing, retention, requests and security intentions |
| Refund/payment | `refund.html` | Cancellation, failed/duplicate payments, refund eligibility, COD, merchant and delivery issues |
| Grievance | `grievance.html` | Named Grievance Redressal Officer, contact details, submission and handling process |
| Merchant | `marchentt_c.html` | Merchant privacy, onboarding, licence, stock, product quality, prescription handling, conduct and termination |
| Rider | `dboyt&c.html` | Rider agreement, KYC, delivery, COD, earnings, privacy, safety and statutory rights |
| Nurse, ambulance, sample collection | `service-partner-legal.html` | Service-specific partner terms, patient consent, clinical/operational scope, safety, privacy and incident handling |
| Shipping, medicine, payments, settlement, sponsored placement, analytics | `operational-policies.html` | Delivery, prescription safety, payment verification, returns, commission/settlement, sponsored listings and analytics consent |
| Policy index | `legal-center.html` | Public navigation to the current policy pages |
| Admin/internal | `docs/INTERNAL_ADMIN_SECURITY_PRIVACY_SOP.md` | Least privilege, KYC access, sensitive data, payment controls, incident response, retention and upcoming compliance |

## Implementation checks — not yet certified complete
1. Confirm the exact registered legal name/entity type and principal address used for the marketplace. “MediFinder India” may be a trade/brand name; do not substitute it for a registered legal name unless correct.
2. The founder, Rejoyan Sarkar, is identified on the public Grievance page as MediFinder India’s Grievance Redressal Officer. Confirm that he monitors the displayed phone/email, records every complaint, acknowledges within 48 hours and closes/redresses within the applicable one-month period. From 1 January 2027, provide the complainant a copy of the complaint as recorded by the officer.
3. Confirm National Consumer Helpline convergence/partnership readiness before the 1 January 2027 E-Commerce Amendment effective date.
4. Implement and evidence seller details at product/checkout stage, written post-purchase seller-information request workflow, ranking-parameter explanation, sponsored labels, prior-price history for discounts, seller-name invoice prominence and annual dark-pattern self-audit/certificate.
5. Confirm merchant commission (currently drafted as 2% of eligible product value), settlement after customer delivery, return/damage responsibility and adjustments match the live merchant agreement and portal.
6. Confirm sponsored placement rates and durations (drafted as ₹10/product/24h and ₹20/banner/24h) match live portal configuration before enabling purchase; server-side gateway verification must be authoritative.
7. Verify the live payment gateway, webhook signature, amount/order matching, COD totals and refund process against the public policy.
8. Verify actual data flows: Supabase tables, Storage buckets, RLS, signed URL expiry, location permissions, analytics consent, email/WhatsApp vendors, payment/logistics providers and access logs.
9. Approve retention periods and deletion workflows for customer, prescription, KYC, patient, specimen, payment, support and audit records.
10. Confirm all portal entry points link to the relevant current agreement and that affirmative acceptance is captured with version, timestamp and account identity where required. Rider acceptance is recorded in `rider_legal_acceptances`; merchant, nurse, ambulance and sample-collector onboarding acceptance is recorded in `partner_policy_acceptances`. Existing verified partners still need a one-time re-acceptance gate before treating the new versions as accepted.
11. Complete a legal review by qualified Indian counsel, including medicines/pharmacy, healthcare services, consumer protection, privacy, employment/partner classification, tax and state-specific requirements.

## Regulatory watch
- Consumer Protection (E-Commerce) (Amendment) Rules, 2026: notified 9 September 2026; effective 1 January 2027. [Official Gazette G.S.R. 789(E)](https://egazette.gov.in/WriteReadData/2026/276125.pdf).
- Digital Personal Data Protection Rules, 2025 and commencement notification: [MeitY official document page](https://www.meity.gov.in/documents/act-and-policies/digital-personal-data-protection-rules-2025-gDOxUjMtQWa?pageTitle=Digital-Personal-Data-Protection-Rules-2025); [commencement timeline text](https://indiacode.ecourtsindia.com/rules/enforcement-timeline-for-the-dpdp-act-e1be0965/).
- Digital Personal Data Protection Act, 2023 and DPDP Rules, 2025: phased commencement; track the official commencement notification and do not claim all provisions are already in force.
- Re-check official Gazette notifications and applicable state/sector-specific requirements before public launch and whenever the service model changes.

## Release rule
Policy pages in GitHub are drafts until reviewed against actual production behaviour and approved by qualified counsel. Do not merge or deploy based only on the existence of these documents.
