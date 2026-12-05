# Executing a reviewed privacy case

Prepared locally on 5 December 2026 under the owner's instruction to continue the remaining privacy work. This is an operator procedure, not a public API or automatic account-deletion feature. No production execution is authorised by merely running the tests or reading this file.

## Installed scope and evidence

Apply and verify `../ELDARADB/MIGRATIONS/2026-12-05-privacy-fulfilment.sql` after the existing privacy migration during the separately approved deployment stage. It adds count/reference-only execution evidence and permits a null account address link for reviewed profile redaction. Existing profile values are not changed by migration. Check the actual `GeoMappingID` type before applying; do not use this migration against an unreviewed schema variant.

`src/privacy/fulfilment.js` derives the subject from an existing request. It requires APPROVED state, the current request version, recorded identity/authority verification, an explicitly approved action, a fresh preview hash, an operator identity and execution authorisation. Erasure also requires a recorded retention review, an elapsed permitted-erasure date, an inactive account and evidence that in-flight processing/relevant sync have stopped. A founder's general instruction to implement this workflow is not a request to erase every customer's records.

The available actions are:

| Action | Actual operation | Important limit |
| --- | --- | --- |
| `REVOKE_ACCOUNT_ACCESS` | Set the configured deleted/inactive status; remove the subject's tokens, devices, reminder-device registrations and pending care notices. | Does not erase health records or change another family member's login. Use only for a verified deletion/withdrawal case, never plan expiry. |
| `WITHDRAW_OPTIONAL_ANALYTICS` | Disable the server preference and add an auditable withdrawal event. | Device choices sync on reconnection/foreground. Provider-held historic events require separate review/fulfilment. |
| `ERASE_PERSONAL_WALKING` | Remove the subject's server walking logs, daily snapshots and goals. | Device-local/OS history is separate; stop relevant upload/sync before executing. |
| `ERASE_PERSONAL_WELLNESS` | Remove the subject's check-ins, edit history and assistance requests. | Uses PatronID ownership, not the author of another person's record. |
| `ERASE_OWNED_FILES` | Erase exact subject-owned S3 keys and, for versioned/suspended buckets, their old versions/delete markers; verify absence; clear owned medicine references and file metadata. | Reject shared references and keys outside the subject prefix. Requires a reviewed bucket fingerprint, explicit bucket/region, permissions and stopped writers. Object lock/retention/permission failures do not count as completion. |
| `ERASE_SELF_HEALTH_RECORDS` | Delete the subject's medicine intake/log/OCR/schedule/master records in dependency order, plus vitals, appointments and activities. | Blocks unresolved medicine-file references. Perform verified owned-file erasure first. It does not delete another patron's records merely because the requesting administrator created them. |
| `REDACT_ACCOUNT_IDENTITY` | Replace the account name with a closed-account label; clear phone, email, DOB, gender and address link on the inactive account row. | This is profile redaction/pseudonymisation, not proof of irreversible anonymisation of every related record. Shared group names, authentication/audit evidence, provider copies and other retained locations need separate review. Preserve a restricted case locator before removing contact fields if still needed for those reviewed actions. |

Each database scope uses a transaction, compares a fresh fingerprint, performs the actual operation, verifies the resulting scope and records counts. Retries using the same key return the original execution reference rather than repeating a completed operation. Retrying after a changed preview requires a new reviewed preview. There are bounded limits: 10,000 rows per registered table, 500 planned files, bounded version pagination. Larger cases need a reviewed batch procedure; they are not silently truncated.

An execution **does not automatically set the privacy request to COMPLETED**. Shared conversations/assignments/reviews, group metadata, authentication/security logs, billing/tax records, consent/case evidence, backups, provider copies and device-held data are not universally erased by these actions. Complete, retain or redact those categories under a documented case-specific decision and verify the outcome before recording a final response. Access exports, other corrections and nomination verification retain their reviewed operator procedures; these erasure actions do not claim to automate them.

## Connection and execution

Use explicit least-privilege `PRIVACY_OPERATOR_*` credentials as described in `PRIVACY_OPERATIONS.md`. Remote connections require certificate and hostname verification; use a provider-issued trusted CA where needed. Do not bypass verification to make a failed preflight pass. There is no application `.env` loading in the operator scripts.

Preview: `node scripts/privacy-fulfilment.cjs preview <request-id> <action>`. Preview uses a read-only transaction and returns counts, missing-table/file-review blockers and a plan hash. It does not print health-record contents or credentials. Treat even this metadata as restricted case material.

The review decision for APPROVED must include `decision.scope`, `approvedActions`, and for erasure `retentionReview` containing `reviewed:true`, `evidenceReference` and `eraseNotBefore`. The date is the result of the applicable legal/category review, not an invented global deletion period. Include the object-store fingerprint independently verified from the intended account/configuration for file erasure. A fingerprint printed from an arbitrary supplied bucket is not itself proof of the correct production bucket.

Execution: `node scripts/privacy-fulfilment.cjs execute <request-id> <approved-plan.json>` with `PRIVACY_OPERATOR_FULFILMENT_APPROVED=true`. The restricted JSON supplies `actor`, current `version`, `scope`, stable `clientKey`, `planHash`, and for erasure `processingStoppedEvidence`. Keep real plan files, evidence and exports outside Git. Merely setting the environment flag does not establish case approval, identity verification, deployment approval or legal permission.

For `ERASE_OWNED_FILES`, additionally provide `PRIVACY_OPERATOR_S3_BUCKET` and `PRIVACY_OPERATOR_S3_REGION` for the independently reviewed store and a least-privilege AWS identity. Preview constructs the same store fingerprint without deleting objects. No S3 calls are made by the ordinary database-only scopes.

Cross-provider work is not one atomic database transaction. If S3 deletion partially succeeds and later work fails, SQL changes roll back but deleted objects are not recreated. Keep the case open, reconcile and retry against the retained metadata; exact-key/version deletion and absence checks are retry-safe. Never report that all external changes rolled back or mark the entire case complete after a partial failure.

## Remaining production verification

The initial certificate issue has been resolved in preparation. The provider CA and private service identity were retrieved through approved authenticated Railway access; strict TLS 1.3 passed and wrong-identity/unrelated-CA checks failed. See DATABASE_TLS_DEPLOYMENT.md for verified values and rollout instructions. Operator tools support the same checks with `PRIVACY_OPERATOR_CA` and `PRIVACY_OPERATOR_TLS_SERVER_NAME`. No remote fulfilment was executed.

Synthetic MySQL tests cover ownership, consent/case gates, inactive status, legal holds, stale previews, real row removal, rollback, retries, identity redaction, wellness edit history, medical dependency order, file blockers and analytics withdrawal. Object-store tests use a mock client and verify exact-key version/marker removal, neighbouring-key preservation, shared references, absence checks and failure/retry behaviour. These are not tests of live S3 configuration, real object locks, device-local erasure, current backup rotation or delivery of a real user's final response.

## Governing retention floor

An elapsed operator-entered `eraseNotBefore` cannot override a longer or unresolved lawful hold. Include each `lawfulHolds` entry with a specific `reason`, `evidenceReference` and `until` (null means unresolved and blocks erasure). When the main DPDP processing provisions apply, the source guard requires `dpdpLastProcessedAt` and `processingEvidenceReference`, and checks a full calendar year in IST rather than a fixed 365 days. The commencement boundary is currently 13 May 2027, based on the reviewed notification; recheck amendments before rollout. The evidence must actually establish the last relevant processing and stopped writers; a fabricated date does not establish compliance. Existing data processed into the regime is not treated as having satisfied its minimum wholly before commencement. No scope runner purports to implement all platform-wide record retention, ordinary cleanup, log storage or backup expiration.
