# Doctor metadata and summary source checkpoint — 14 December 2026

The work-branch checkpoint commits specialty lookup/ID links, medicine doctor/OTC links, optional private prescription storage/cleanup and medicine doctor labels in Health Insight Summary. All corresponding approved scoped API deployments are already live; the current Railway API deployment is caa2d3b8-6465-422f-a4b3-8e77b1bb1db2. No main-branch change or production deployment is part of this commit.

The development branch also contains earlier unreleased privacy/security work. Do not deploy it wholesale to obtain these features. The live source is the scoped candidate preserved in the local parent output/health-insight-medicine-doctors-2026-12-14/staging/ELDARAAPI with its SHA-256 manifest. Local development integrates with draft privacy wrappers already present on this branch; the deployed baseline does not enable that work.

Validation: 344 tests including every opt-in SQL suite passed without skips in isolated synthetic MySQL. All 128 current production schema definitions restored with zero rows and events disabled. No live records, environment variables, notification settings, existing medicine procedures or other deployed code were changed by this source/checkpoint operation. Tests now handle the current schema already containing doctor-link fields while preserving exact link assertions and all original non-link field comparisons.

Mobile build request: keep version name 1.9.14; higher Android code 24002. R8 and memory work remain deferred; no AAB or Railway deployment. See the canonical ELDARADOCS/30_APPROVED_UPDATES_AND_APK_1_9_14_24002_2026_12_14.md in the parent workspace for the final artifact handover.
