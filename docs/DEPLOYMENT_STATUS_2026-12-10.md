# Railway deployment check — 10 December 2026

Read-only verification for the request to commit/push the current app, API and database work and check production status. No deployment, production variable change, price update or SQL mutation was performed.

## Observed production state

- Railway project: ELDARADEV; environment: production; API service: ELDARAAPI.
- Active API deployment: 94b8e9b4-ce1b-4c36-91d8-f42701ce8ec6, SUCCESS, created 9 December 2026 at 16:13:14 UTC. Public health check returns HTTP 200 / UP.
- GitHub automatic deployment source is Prochele/ELDARAAPI, branch main. The work/consolidated-functional-update-2026-12-05 branch is separate.
- The live plan catalog still returns Premium MonthlyPrice 799 with no Pricing GST breakdown.
- BILLING_SERVICE_SAC is absent in Railway. BILLING_INDIA_ENABLED is true; PLAN_CONTROLS_ENABLED is false. No flags were changed.
- BillingIntent, BillingPurchase and PaymentTransaction exist, but their PricingJSON columns are absent.
- BillingInvoiceSequence and BillingTaxInvoice tables are absent. PatronPlanSelection exists from the earlier approved rollout.

## Pending coordinated rollout

The new GST backend and migration are not deployed. The reviewed migration is MIGRATIONS/2026-12-10-gst-pricing.sql in ELDARADB. The owner-selected SAC is 998439, with base ₹799.00, GST ₹143.82 and final total ₹942.82. See GST_PRICING.md for the exact settings, immutable historical pricing and deployment prerequisites.

Before release, prepare and approve the production candidate against the existing minimal deployment; do not assume every change on the consolidated development branch is already enabled in production. Coordinate the additive migration, API update, SAC setting and Google Play final price with the updated app. Preserve existing receipts and paid expiry dates. Existing installed versions need compatibility review before enabling the tax-inclusive price.

The caretaker visual/interaction changes are primarily mobile app updates. They require an updated installed app and are not delivered by restarting Railway.
