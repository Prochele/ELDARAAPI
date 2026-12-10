# GST production rollout — 10 December 2026

The owner explicitly approved the API deployment, additive GST migration and SAC 998439 configuration, then separately approved the Indian Google Play price change to ₹942.82. Release APK/AAB builds remain prohibited until requested.

## Railway deployment

- Project ELDARADEV, production environment, ELDARAAPI service.
- Deployment `96fde141-c9bc-4ce1-8512-2ee93f4de937` is SUCCESS. Live health returns HTTP 200 / UP.
- The candidate was prepared against the exact previously deployed minimal source, `94b8e9b4-ce1b-4c36-91d8-f42701ce8ec6`, preserving unrelated deployed files. It contains 15 changed code files plus the GST migration. The consolidated development branch was not deployed wholesale.
- GitHub automatic deployment still tracks `main`; the consolidated work branch remains separate. This rollout used the Railway CLI upload.
- `BILLING_SERVICE_SAC=998439` is configured. `BILLING_INDIA_ENABLED=true` and the disabled plan-controls flag are unchanged.
- Live `/api/plans` returns Premium base ₹799.00, GST ₹143.82 (18%) and total ₹942.82. Free plans remain free. Database PlanMaster base price remains 799.00.

## Database migration

Applied `ELDARADB/MIGRATIONS/2026-12-10-gst-pricing.sql` twice to verify idempotency. SHA-256: `113c2ac2747a21ff658aaeb2369092140818f4acf844a19e0266162c73b80be1`.

The migration adds nullable `PricingJSON` columns to BillingIntent, BillingPurchase and PaymentTransaction, plus BillingInvoiceSequence and BillingTaxInvoice tables. Historical payment amounts and account plan/expiry fingerprints match preflight, and historical pricing snapshots remain null. No customer records were removed or rewritten; the MySQL service was not redeployed.

The scoped backup contains affected table definitions, non-secret rollout settings and aggregate integrity checks. It excludes customer rows and secret settings.

## Google Play price

The Play Console saved the Indian `com.eldara` / `eldara_premium` / `monthly-prepaid` price as INR 942.82. Independent catalog readback confirms the total. All other product configuration is preserved, including its existing prepaid period and extension setting. No subscription purchase was initiated.

The service account could read the catalog but the attempted price-update workflow returned HTTP 403. The approved price change was therefore completed through the signed-in Play Console; no permissions were expanded.

The pricing screen still labels India “No VAT.” The merchant payments tax profile/GSTIN was not edited during this rollout. Saving a total price does not confirm that Google's merchant GST setup is complete; that setup and provider invoice testing remain separate checks.

## Verification and remaining release work

The exact candidate passed 114 API tests (7 optional integration tests skipped) and 21 isolated MySQL integration tests. Production verification passed for health, GST totals, free prices, SAC, authentication guards, rejection of old checkout requests before order creation, preserved flags and historical payment/expiry integrity. GST quote errors now return actionable 400/409/503 statuses rather than generic 500 errors.

Local operator evidence is in `output/gst-rollout-2026-12-10/`: SOURCE-MANIFEST.json, PREFLIGHT.json, MIGRATION.json, PRODUCTION-VERIFICATION.json, GOOGLE-PLAY-VERIFICATION.json and candidate test logs. These contain no credentials or customer rows.

The full GST breakdown and caretaker visual changes require the updated mobile app. Older app checkout requests may receive an update prompt. No APK/AAB was built, no live payment or OTP was initiated, and physical-phone checkout/invoice delivery remains unverified. Railway deployment does not install the mobile UI changes on users' phones.

## Later approved report-email rollout

Production deployment `78a471ec-7bd9-4d33-b506-39bd223c272b` supersedes the GST
deployment above, preserving its code/settings and adding only the report-mail
worker, email template and additive outbox migration. It reached SUCCESS, and
health/GST/authentication/integrity verification passed again. New report alerts
are enabled from `2026-12-10T12:17:01Z`, addressed only to `info@prochele.com`,
including the user's reason. One separately approved synthetic test email was
accepted by SES; mailbox arrival and a real report's full path remain unverified.
See `CARE_REPORT_EMAIL_2026-12-10.md` for scope, checks and receipt locations.
No APK/AAB/native build or store action was performed.
