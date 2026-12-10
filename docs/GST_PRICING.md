# Premium pricing and GST

New monthly Premium quotes use the PlanMaster base price ₹799.00, GST at 18% ₹143.82, and total ₹942.82. PlanMaster.MonthlyPrice stays 799.00; do not replace it with 942.82. The catalog exposes BaseMonthlyPrice, tax-inclusive MonthlyPrice and integer-paise Pricing metadata. Free plans stay free. The app shows the breakdown on plan selection and final registration submission. A changed or unconfirmed quote stops checkout before the payment UI opens.

The merchant GSTIN is 33AAQCP1913L1Z7, registered from 7 December 2026 according to the supplied registration certificate. The certificate does not state a service classification code. The owner selected SAC 998439 (Other on-line content n.e.c.) for ELDARA Premium subscriptions. BILLING_SERVICE_SAC is configured locally as 998439 and documented in .env.example; it remains an explicit deployment setting. This records the owner’s classification decision and does not claim an independent tax determination. New checkout refuses to proceed if the deployment setting is missing or invalid; existing receipt recovery remains available. The synthetic code 999999 appears only in tests and must never be used in production. The supplied HSN/SAC directory and its software search result are not accountant confirmation of the subscription classification.

## Deployment status and merchant setup

The owner-approved Railway deployment on 10 December 2026 applied the additive 2026-12-10-gst-pricing.sql migration and set BILLING_SERVICE_SAC=998439. The migration adds nullable pricing snapshots and the invoice sequence tables; production integrity checks confirm historical payments and account expiry dates were preserved. The live catalog exposes ₹799.00 + ₹143.82 GST = ₹942.82. The separately approved Google Play Indian prepaid monthly price was saved and read back as ₹942.82; never add 18% again to that total. See DEPLOYMENT_STATUS_2026-12-10.md for deployment evidence and scope.

Review invoice setup with the auditor and submit the merchant GSTIN in the relevant payments profile. That profile was not edited in this rollout; the Play pricing screen still shows “No VAT.” A saved final price does not verify Google's GST merchant configuration. Release builds require separate approval and remain unbuilt.

## Settlement and recovery

Each intent/order stores an immutable quote, including GSTIN, classification, recorded state of supply and tax components. Settlement copies it to the receipt. Tamil Nadu uses CGST 9% and SGST 9%; other recorded Indian states use IGST 18%. Existing payments without a pricing snapshot retain their original amounts and reporting treatment. A later catalog price change does not block recovery of an earlier verified Play payment. Provider-authorized discounts allocate the actual total proportionally. Refund reporting uses cumulative allocation to avoid rounding drift across partial refunds. External transaction reporting sends the base and tax separately.

GST invoices use the recorded quote, a shared consecutive fiscal-year series, and a unique payment key to prevent duplicate numbering. Original invoice behavior is retained for historical payments. Invoice generation tests do not send emails. Paid access cannot be renewed before expiry; payment recovery does not create another payment.

## Validation

Mobile unit tests and type checks, API regression tests, disposable MySQL migration/settlement/concurrency tests, and offline Android/iOS simulator layout checks cover this change. Native checkout and tax invoices require a provider test after the selected SAC and payment-account configuration are deployed; no live payment or physical-phone validation has been performed for this GST change. No APK/AAB has been built.
