# Privacy readiness review — 5 December 2026

Work started now under the existing authorisation for local preparation. No production application/database configuration, customer records or release artifact was changed. The specifically approved temporary Railway SSH account key was registered and subsequently removed, with removal verified. It is an initial evidence register, not a completed security audit or a compliance certificate.

## Original source findings (subsequently addressed locally)

| Finding | Evidence | Next engineering action | Acceptance evidence |
| --- | --- | --- | --- |
| Database TLS certificate verification is explicitly disabled | `src/config/db.js:26–28` sets `rejectUnauthorized:false` | Prepare verified TLS configuration with a trusted provider CA and hostname verification. Validate the actual provider certificate chain in staging before deploying; changing this blindly could break every database-dependent feature. Do not introduce an insecure fallback. | Trusted connection succeeds; untrusted certificate/incorrect hostname fails; account, records and reminder queries pass against the approved environment. |
| Upload middleware has no explicit application byte/count limits | `src/routes/file.routes.js:9` uses memory storage without Multer limits | Establish a supported size/type policy from actual app upload needs, then enforce bounded files/fields/parts and signature validation before storage/OCR. Preserve existing valid prescription/report uploads. Reverse-proxy limits have not been inspected. | Boundary-sized valid uploads succeed; oversized/malformed/unsupported content fails with a clear response and causes no S3/OCR call. |
| S3 deletion currently addresses an object key without a version identifier | `src/utils/s3.util.js:57–63` | Inspect actual bucket versioning, retention/object-lock and lifecycle configuration. If historical versions exist, include them in the reviewed erasure plan where legally permitted. Current source alone cannot prove that all stored copies are removed. | Approved versions removed or documented as retained; retries verified; no unrelated patron object is affected. |
| Review status does not execute request fulfilment | `src/privacy/operations.js:45–54` updates request/event tables only | Implement a subject/category inventory, read-only preview, scoped approval and resumable fulfilment with independent verification. Include files, devices/sessions, processing withdrawal, shared-record review and processor follow-up. | Synthetic end-to-end cases prove actual outcomes, safe retry, ownership and retained-category explanations before any production erasure is authorised. |

These findings are not proof that exploitation or a breach has occurred. Source review does not establish live bucket settings, database network exposure, account permissions or proxy behaviour.

Local implementation progressed after this initial review: `databaseOptions.js` now enforces certificate/hostname verification with private-CA support; uploads have a 25 MiB cap, bounded multipart fields and supported-content signature checks; `privacy/fulfilment.js` and `privacy/objectErasure.js` perform the reviewed scopes documented in `PRIVACY_FULFILMENT.md`. These changes are not deployed. A strict connection preflight against the locally configured database endpoint identified a private/self-signed CA requirement; no data/settings were changed and the endpoint's identity was not treated as verified. That initial certificate-access issue is now resolved: the public CA and actual private identity were retrieved through specifically approved authenticated Railway access; TLS 1.3 verification passed, while an incorrect identity and unrelated CA failed. The temporary SSH key was removed and its removal verified. See DATABASE_TLS_DEPLOYMENT.md. Applying this verified configuration remains the separately held rollout stage.

## Read-only object-store checks completed

The configured ELDARA S3 bucket was queried through the existing credentials on 5 December 2026 without reading file contents or changing settings. All four bucket public-access-block controls were enabled. Default encryption returned AES256. Versioning was not enabled. The API reported no bucket policy and no lifecycle configuration. Absence of a bucket policy does not mean public access; no claim is made here about every IAM/ACL grant, historical object or recovery copy.

This confirms specific current controls instead of leaving all storage security unverified. Automatic object expiry is not configured; do not introduce a blanket age-based expiration rule that could delete files still required by active care records. The reviewed fulfilment implementation now provides exact-object deletion with verification. A scoped retention/backup configuration and IAM review remain distinct tasks.

## Backup evidence already exists

`../ELDARADB/docs/2026-11-17-backup-verification.md` records a successful isolated restoration of the 17 November 2026 full backup: all 56 tables and stored-program inventory matched, checksums passed, networking/events were disabled for the restore, and temporary restored data was removed.

Therefore “backup recovery has never been tested” would be incorrect. Current read-only Railway metadata now confirms daily snapshots with six-day retention and weekly snapshots with 27-day retention, with 5 December recovery-point entries in both schedules. Two manual entries have no expiration and require a purpose/hold/end-date review. Continuous PITR is disabled and reports image/start-command blockers; enabling it would be a distinct infrastructure change. A current privacy-aware restore rehearsal, coverage/access checks and prevention of deleted-data resurrection remain to verify. No private backup was opened or copied for this review.

## Retention and deletion preparation

The retention schedule must identify category, purpose, subject, owner, active-use period, deletion trigger, legal minimum/exception, backup/provider treatment and fulfilment evidence. Do not assign arbitrary permanent retention or erase another adult's lawful care records because a linked administrator asks to delete their own account.

Review groups separately:

- Authentication, OTPs, device/session tokens and preferences.
- Account/contact/address information and family-group membership.
- Medicines/intake, vitals, appointments, activities, reports, uploads and OCR data.
- Walking history/goals, wellness check-ins/edit history and assistance requests.
- Care assignments, conversations, reviews, blocks and safety reports.
- Billing/tax evidence, consent/authority evidence and privacy cases.
- Security logs, backups and vendor-held copies.

The existing seven-day walking/wellness app-history behaviour is not by itself a legal retention decision. Assess Rules 6 and 8, including the one-year retention provisions and their commencement, before deciding whether short-lived product history also needs a separate restricted legal-retention arrangement. Do not change production cleanup or promise immediate erasure while that decision is unresolved. The final category policy needs specific legal/purpose decisions; the owner's prompts already constitute company decisions. No generic company-approval step blocks local preparation.

## Provider review started

The following official public sources were opened on 5 December 2026. Public documents are an initial reference; this review has not verified Prochele's contracting entity, acceptance/account records, enabled product coverage, deployment regions or optional retention settings.

| Provider | Public source checked | Remaining evidence |
| --- | --- | --- |
| AWS | [Data privacy overview](https://aws.amazon.com/compliance/data-privacy-faq/) | Applicable customer agreement/DPA and service terms; actual S3/SNS/SES regions, policies, lifecycle/versioning, access and deletion support. |
| Firebase / Google | [Firebase Data Processing and Security Terms](https://firebase.google.com/terms/data-processing-terms) | Which enabled services reference these terms; account acceptance; separate Analytics and Google Play billing terms/roles; actual settings and data retention. Do not assume every Google service has the same processor role. |
| Railway | [Data Processing Addendum](https://railway.com/legal/dpa) | Applicable customer/account agreement, hosting regions, subprocessors, production database TLS, operator privileges, backup retention and deletion support. |
| OpenAI API | [Data Processing Addendum](https://openai.com/policies/data-processing-addendum/) | Applicable API organisation/contract and account settings; OCR data handling, endpoint-specific retention, subprocessors/transfers and deletion assistance. Do not assume special retention settings are enabled. |
| Razorpay | [Privacy Policy](https://razorpay.com/privacy-policy/) | Actual merchant agreement, applicable processing roles and statutory payment retention; contractual deletion/incident arrangements. The privacy policy alone is not evidence of every merchant obligation. |

Private directory agencies and the advocate are independent contacts according to the owner. This does not automatically make them ELDARA processors or prove listing permission. Review the source/permission for listing their contact details and retain the already drafted independence, calling and dispute disclosures. No provider was contacted and no agreement was accepted by this review.

## Legal and company decisions

The owner approved Dr. Imtiaz Sajid Baig as Grievance Officer with info@prochele.com on 5 December 2026. Local app/API/website notices now include that disclosure; ELDARA Customer Support remains the routine support identity. Publication, mailbox monitoring and cover still need actual operating evidence. Complete a requirement/evidence mapping for notices, consent/withdrawal, adult/representative authority, rights fulfilment, processor contracts, security, retention, breach response and complaint handling.

Legal references already reviewed in this work: [DPDP Act](https://www.indiacode.nic.in/bitstream/123456789/22037/1/a2023-22.pdf), [2025 Rules](https://www.meity.gov.in/static/uploads/2025/11/53450e6e5dc0bfa85ebd78686cadad39.pdf), [commencement](https://www.meity.gov.in/static/uploads/2025/11/c56ceae6c383460ca69577428d36828b.pdf), [corrigendum](https://www.meity.gov.in/static/uploads/2025/12/3c7ebbae0e5456f493f486e6845df86b.pdf), and [CERT-In Directions](https://www.cert-in.org.in/PDF/CERT-In_Directions_70B_28.04.2022.pdf). Distinguish current obligations from the DPDP provisions commencing later. These references are not a completed assessment of every law applicable to Prochele.

## Release boundary

Continue local engineering and evidence collection while the current Play submission is reviewed. Keep production unchanged. Database/API staging deployment, production changes, website publication and release artifact/store stages retain the existing approval gates. Confirmed current payment findings and physical-phone validation remain part of the consolidated release acceptance checks.

## Local validation and implementation record

- Full API regression suite: **161 passed, zero failed, zero skipped**, including disposable MySQL suites on synthetic data. Existing billing, care, medicine-date, morning-reminder, walking and wellness checks pass alongside the new cases.
- Actual scoped fulfilment now covers access revocation, profile redaction, server walking/wellness/health erasure, exact owned-file erasure and optional analytics withdrawal. Ownership, legal holds, stale previews, provider failures, SQL rollback and retries were exercised. Shared/unselected records and external/device/backup categories remain explicitly outside any single scope; a partial scope cannot automatically complete a whole request.
- New database migration and API changes are local only. No production migration, erasure, configuration change, mobile build or publication occurred.
- Company authorisation is no longer a generic pending item: the owner explicitly directed that their prompts constitute company decisions for this work. Remaining entries must identify specific missing evidence, applicable legal constraints or a separately held release stage.

## Final continuation checks

The Grievance Officer disclosure is owner-approved and synchronised across local app/API/website notices. OCR now uses `store:false`, with provider retention limitations documented. Remaining active authentication/care/provider logs were redacted; mobile debug output no longer includes values or Error objects. Mobile: 176 tests across 25 suites passed, TypeScript passed; all modified source files had zero ESLint errors (61 warnings remain). API: 161 tests passed with all disposable MySQL suites enabled, plus post-change IST calendar-year boundary checks. No production migration or erasure occurred.


## 6 December continuation

The earlier retention/recovery gaps above are historical findings. Restricted capture/expiry, selected correction versions, durable encrypted request receipts/internal-event outbox, separate Indian protected-store worker, operator holds/session containment and privacy-aware SQL restore are now prepared. See RETENTION_COVERAGE.md and RESTRICTED_RETENTION_DEPLOYMENT.md for exact coverage and deployment limits. Actual encrypted synthetic S3 write/read/erase passed without customer-file access or bucket changes; its receipt is committed under evidence/.

CloudFormation ValidateTemplate was denied by the existing AWS identity (AccessDenied); no resource was created. OpenAI and Firebase account tabs returned blank page content, so account-specific contracts/settings could not be verified. Android device listing succeeded but found no attached physical phone. These are concrete remaining evidence/access limits, not a generic lack of company authorisation. No production migration, release build, app install or publication occurred.
