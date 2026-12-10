# Caretaker report email alerts

Status: deployed and enabled in Railway production on 10 December 2026, under
the owner's explicit rollout approval. One separately approved synthetic test
email was accepted by AWS SES. No real user report or APK/native build was made.

## Agreed behaviour

After a new conversation report is saved, email `info@prochele.com` with its ID,
submission time in IST and the reason supplied by the user. Do not copy the
conversation transcript, phone numbers or other profile fields. The reason
itself can contain personal information; including it was explicitly requested.
The administrator portal is currently local, so the email instructs the owner
to open **Caretaker Reports** without inventing a public link. An optional HTTPS
portal link can be configured if the portal is hosted later.

Report submission is independent of email delivery. The API's existing report
transaction is unchanged. A separate worker discovers committed reports and
queues them; queue/database/mail outages cannot undo a saved report. A cutoff
configured at activation prevents historical reports being emailed unexpectedly.
Delivery runs on the server after the report is saved, even if the user closes
the app. It needs no new mobile permissions or on-device background task.

## Delivery implementation

- Additive `migrations/20261210_care_report_email.sql` creates one delivery-state
  table, keyed by report ID. It does not duplicate the report reason or replace
  existing data, tables or stored procedures.
- The API worker polls every 30 seconds when explicitly enabled. Database leases
  and `FOR UPDATE SKIP LOCKED` coordinate multiple API instances. A crashed claim
  becomes available after five minutes.
- AWS SES uses the existing email configuration/sender. The recipient is fixed
  to `info@prochele.com`. HTML report text is escaped; a plain-text version is
  included. User content is excluded from subjects and worker logs.
- Failed sends retry after 1, 2, 4, 8, 16, 32 minutes, then hourly. Each SES call
  has a 20-second abort timeout. Missing provider acceptance is treated as a
  retryable failure. Accepted alerts are not sent again during normal processing.
- `SentAt` and `ProviderMessageID` mean SES accepted the message, not that mailbox
  delivery is guaranteed. A crash/lost response after SES acceptance can produce
  a duplicate alert on retry; the subject's stable report ID identifies it.
- Report records remain in the admin queue regardless of email state. Reporting
  still does not automatically block or ban either participant.

## Activation procedure

1. Verify the existing SES sender configuration and recipient delivery capability.
   No new credentials belong in this repository or in test output.
2. Apply the additive migration to the intended Railway database. It is safe to
   rerun; verify the table and leave existing reports/data intact.
3. Deploy this API code and set `CARE_REPORT_EMAIL_START_AT` to the actual UTC
   activation time, exactly `YYYY-MM-DDTHH:mm:ssZ`. Report timestamps in the
   existing database are interpreted as UTC; verify its timestamp configuration.
4. Set `CARE_REPORT_EMAIL_ENABLED=true`. Leave `CARE_REPORT_ADMIN_PORTAL_URL`
   empty while the portal is local. If later supplied, it must be an HTTPS URL
   without embedded credentials.
5. Confirm new submissions enter the outbox. Perform a real test report/email
   only with the user's approval for that live test; inspect receipt separately
   from SES acceptance. The approved rollout's synthetic-email result is below.

Setting the enabled flag to false stops delivery attempts while reports continue
to save. Keep the outbox table and its sent state when disabling or rolling back.
Deleting sent state can cause duplicate alerts on reactivation.

Operational checks (read-only):

```sql
SELECT O.ReportID,O.Attempts,O.NextAttemptAt,O.LeaseUntil,O.SentAt,
       O.ProviderMessageID,O.LastErrorCode
FROM CareReportEmailOutbox O ORDER BY O.ReportID DESC LIMIT 50;
```

## Verification

The API regression suite and isolated real-MySQL tests cover email content and
escaping, the fixed recipient, optional URL validation, activation cutoff,
backoff, missing acceptance, competing workers, expired leases, late committed
reports and recovery after a queue outage. The migration ran twice against both
a minimal schema and the complete existing caretaker schema. All 46 stored
procedures were preserved and the existing caretaker workflow tests passed.

Local review artifacts and logs: `../../output/report-email-2026-12-10/`, including
`email-preview.html` and `email-preview.txt`. The example is synthetic and unsent.

## Production rollout — 10 December 2026

- Railway project **ELDARADEV**, production **ELDARAAPI** deployment
  `78a471ec-7bd9-4d33-b506-39bd223c272b` reached SUCCESS; API health is UP.
- The candidate was based on the exact prior GST deployment
  `96fde141-c9bc-4ce1-8512-2ee93f4de937`. All 161 recorded deployed-source hashes
  were checked before preparation. Only the server's worker startup, email
  utility, new report-mail worker and additive migration were changed for
  deployment. Unreleased privacy/retention code was not deployed.
- Applied the outbox migration twice to verify idempotency. Its foreign key,
  eight columns and initially empty state passed verification. Existing reports,
  46 stored procedures, payment amounts and account plan dates were preserved.
  A scoped table-definition backup was taken without exporting customer rows.
- Set `CARE_REPORT_EMAIL_ENABLED=true` and
  `CARE_REPORT_EMAIL_START_AT=2026-12-10T12:17:01Z`
  (**17:47:01 IST**). Only reports created at/after this cutoff are discovered.
  The recipient is fixed to `info@prochele.com`, with the reason included.
  The portal URL remains unset because the admin portal is local.
- Verified sender/domain SES identity status and sending quota. The production
  candidate passed **122 API tests**, with eight optional integration tests
  skipped, plus **14 isolated MySQL tests**, with no skips/failures. The local
  synthetic MySQL instance was stopped afterward.
- Live health, authentication guards, activation settings, preserved unrelated
  Railway variables and unchanged GST total **₹942.82 / SAC 998439** passed.
  MySQL was not redeployed; plan controls remain disabled.
- The owner approved one clearly marked synthetic test alert. At
  **17:49:23 IST**, AWS SES accepted it (HTTP 200). Subject:
  **[TEST] ELDARA report email alerts enabled - no action required**.
  The exact candidate's mailer and production SES configuration were used
  locally. No CareReport or outbox row was fabricated. Provider acceptance is
  verified; arrival in the mailbox is not independently verified.
- Direct container source hashing was unavailable because no Railway SSH key
  is configured; no key/access was added. MySQL performance-schema counters are
  disabled, so polling could not be independently observed there. The deployed
  source/activation and clean startup logs were verified, but a real new report
  has not yet exercised the complete production report → outbox → email path.

Sanitised receipts are in `docs/evidence/report-email-rollout-2026-12-10/`.
Operator scripts, candidate source and test logs remain under
`../../output/report-email-rollout-2026-12-10/`. No mobile build or store action.

Laptop keyboard restoration is independent of this API feature: Android's
`hw.keyboard=yes` was restored and its emulator restarted with its data intact;
Android enumerates the physical qwerty keyboard. iOS Connect Hardware Keyboard is
enabled and a laptop key was verified in an unsent sample message, then cleared.
