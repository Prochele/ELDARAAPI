# Backend checkpoint — 14 December 2026 IST

The eight-task backend is live on Railway deployment `ed2706ec-c952-4254-8776-28548cb08899`. The latest database structure is exported under the sibling `ELDARADB/CURRENT` folder (schema only).

This development branch contains additional unreleased privacy/security workflows, restricted retention/erasure, logging, input/upload/OCR hardening and TLS/operator tooling. The branch is not byte-identical to Railway. The BMI/facial draft erasure scope additions are a separate commit. These additional changes are not prerequisites for the eight tasks. Do not deploy the entire development branch without separate behaviour/configuration review and approval.

Production currently watches `main`. This checkpoint commits/pushes the development branch only and does not redeploy Railway. Existing scoped deployment source is retained in the parent workspace at `output/medicine-ending-alerts-2026-12-13/staging/ELDARAAPI`.

Local API configuration currently connects to Railway MySQL; there is no independently synchronised laptop production-data replica. No records, credentials, environment files or Firebase service-account keys are included in this checkpoint.

Validation: 172 API regression tests passed, 15 opt-in checks skipped; the five scoped health-task SQL suites separately passed 51 tests with no skips against synthetic isolated MySQL. Physical-phone scan, measurement/feedback, Caretaker scope, PDF and actual 8 AM notification delivery still require acceptance. No store publication or new Railway deployment was performed.
