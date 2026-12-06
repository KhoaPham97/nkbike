# MISA integration for NHAT KHANG BIKE

## Scope and safety

This is a staged integration. The current implementation exposes a protected readiness endpoint only. It does not authenticate to MISA, create or publish invoices, sign documents, submit tax declarations, or make tax payments.

Do not enable production issuance/submission until MISA has approved the app integration, the tax profiles and invoice templates are verified, and an end-to-end sandbox test has passed.

## 1. meInvoice

Official MISA developer onboarding describes creating an application, requesting integration access, and receiving ClientID/Secret. The meInvoice API documentation includes invoice templates, invoice creation/publication, status lookup, PDF/XML download, and a specific USB-token signing workflow.

Ask MISA to:
1. Enable the meInvoice API for the exact tax code(s) used by NHAT KHANG BIKE.
2. Issue ClientID and Client Secret, and provide the current authentication flow, scopes, production/sandbox base URLs, rate limits, and callback/webhook options.
3. Confirm whether one application can access both the individual and company tax profiles, or whether separate app credentials/tenants are required.
4. Confirm the supported USB-token signing workflow for this account and whether signing must happen on the user's Windows workstation.
5. Provide the invoice template IDs, series, invoice type, tax-code status, and sample payloads for the registered business activities.

Backend environment variables (Render secret environment; never frontend):
- `MISA_MEINVOICE_BASE_URL` — use the exact base URL supplied by MISA; sandbox first.
- `MISA_MEINVOICE_CLIENT_ID`
- `MISA_MEINVOICE_CLIENT_SECRET`
- `MISA_MEINVOICE_TAX_CODE` — only if the integration account is for one tax code. For multiple profiles, confirm MISA's tenant/auth model before implementation.

The current `GET /api/tax/misa/status` endpoint reports whether these values are present. It deliberately does not expose their values or claim that MISA authentication has succeeded.

### Invoice lifecycle planned

1. Resolve order owner (individual/company) and verify the seller tax profile.
2. Validate buyer, goods, quantities, discounts, payment method, tax treatment, and invoice series.
3. Generate a stable UUID RefID and persist an invoice draft with an immutable payload snapshot.
4. Preview and approve the draft.
5. Submit through the MISA-supported USB-token workflow; never silently publish.
6. Persist MISA transaction ID, invoice number, lookup code, tax-authority status, XML/PDF references, and timestamps.
7. Reconcile cancellations/returns using MISA's permitted adjustment/replacement workflow; never delete an issued invoice.

Idempotency: one stable RefID per internal invoice. Retries must query the existing RefID/status before any new publication attempt.

## 2. mTax and USB Token

The currently documented MISA mTax workflow requires the MISA KYSO utility and a valid USB Token connected to the local computer. The documented filing flow is to upload the XML declaration (including required appendices), choose Sign and Send, and then check the tax authority's receipt/result. This is a local signing workflow, not a server-side signing capability.

Therefore:
- nk-admin should prepare and validate tax workpapers and export the exact XML/package format accepted by the selected declaration type.
- An authorized user opens MISA mTax on the Windows workstation, attaches the XML and required appendices, signs with USB Token using MISA KYSO, and sends.
- The user records or imports the submission receipt, acceptance/rejection status, and payment receipt back into nk-admin.
- Do not upload the USB Token private key, PIN, or MISA password to Render/Cloudflare.
- Do not automate browser login or simulate user actions as a substitute for an approved API.

Before building automatic mTax submission, obtain written confirmation and API documentation from MISA for third-party declaration creation, signature, submission, status retrieval, and tax payment. Until then, the supported design is assisted filing with a human approval/signature step.

## 3. Data ownership and accounting controls

- Keep individual and company tax profiles separate, with separate tax codes, invoice series/templates, and authorization.
- Every order/revenue row must have an explicit legal seller before it can enter a filing batch. Unassigned rows are blocked.
- Reconcile platform gross sales, platform deductions/withholding, refunds, cancellations, chargebacks, and payouts separately.
- Do not infer tax rates from generic defaults. Rates and filing treatment must be confirmed for the entity, activity, and applicable period.
- Keep a full audit log of payload, operator, approval, MISA request/response identifiers, and tax receipts. Redact credentials and personal data in logs.

## 4. Rollout gates

1. MISA confirms API entitlement and sends sandbox credentials.
2. Confirm individual/company tax-code arrangement and template/series mapping.
3. Connect sandbox and read templates/certificate metadata.
4. Test draft, preview, USB-token signing, publish, status, and download.
5. Reconcile sample orders and refunds against platform statements.
6. Run a period in parallel with the accountant's existing process.
7. Enable production only after written sign-off by the authorized tax/accounting owner.

## Official references

- MISA Developer Portal: https://developer.misa.vn/products-openapi/MEINVOICE
- meInvoice integration docs: https://doc.meinvoice.vn/itg/intro.html
- MISA mTax filing guide: https://helpmtax.misa.vn/kb/nop-to-khai-thue/
