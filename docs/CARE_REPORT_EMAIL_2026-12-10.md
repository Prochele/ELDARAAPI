# Caretaker report email alerts

Status: implemented and tested locally. Not deployed or activated in Railway.
No APK/native app build and no real email or report was submitted during testing.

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

## Activation, after deployment approval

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
   from SES acceptance. No live test has been done yet.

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

Laptop keyboard restoration is independent of this API feature: Android's
`hw.keyboard=yes` was restored and its emulator restarted with its data intact;
Android enumerates the physical qwerty keyboard. iOS Connect Hardware Keyboard is
enabled and a laptop key was verified in an unsent sample message, then cleared.
