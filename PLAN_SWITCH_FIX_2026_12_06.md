# Live 1.9.11 plan issues — 6 December 2026

The owner prioritised these six issues before the isolated privacy infrastructure proposal. That proposal, new evidence bucket/Object Lock, worker provisioning and AWS access changes remain deferred. This is source preparation on the existing consolidated work branch; no production flag, plan, payment, date or release artifact was changed.

## Verified diagnosis

The user reports Android 1.9.11 live. A read-only request to the app's public API returned health version 1.9.10 / revision 6f65287454dde6cfaffc78424ee0fe4a425e6621 and `/api/billing/config` enabled=false, duration=P1M, autoRenewal=false. Mobile/API package versions are separate; the disabled billing capability is the direct cause of the unavailable-renewal message. The mobile screen offered the payment action without checking this capability.

A separate authenticated read-only Railway configuration check also found BILLING_INDIA_ENABLED=false and PLAN_CONTROLS_ENABLED=false. Google Play catalog validation with the existing service identity passed: Premium is ACTIVE, prepaid P1M, available to new Indian subscribers, INR price matches ₹799. No purchase, acknowledgement, refund, enrolment or setting was made by these checks. Catalog readiness alone is not complete production billing acceptance.

Legacy `sp_user_signup` and the legacy account-plan repository grant one year. The newer screen exposes the saved entitlement date; it does not calculate a monthly date itself. Future verified monthly purchases use calendar-month logic. Prepared corrections remove the unconditional year from future legacy signup/plan-change paths, including IST month-end behaviour. Existing dates/ledger entries must not be blindly shortened or rewritten. The account-specific investigation is kept out of this repository; no personal phone/email or transaction token is recorded here.

## Changes prepared

1. Remove the dashboard renewal panel entirely. Expiry, renewal and remaining paid time belong in Change Plan. Removing its component also removes its extra foreground/focus profile refreshes.
2. The website's plan-management store link reads **Update ELDARA for Android**.
3. Future legacy monthly signup/payment grants use a calendar month instead of a year. Existing entitlements retain their recorded dates pending an evidence-based review; do not make the display invent a fresh month. Free plans do not show a paid-validity card.
4. Replace the repeated “no automatic charges” copy with **Renew manually** / **One month · Renew manually**. This means prepaid renewal requires the user's next payment; it does not mean paid access is free. Registration and the matching legal archive/site text are aligned.
5. One full-width primary action, followed directly by a shorter, outlined **Check payment** secondary button (restores completed purchases) with consistent 8dp spacing. Both have bounded minimum touch sizes and keep large-text wrapping. The active action owns its loading indicator; choices lock during processing. Refresh the authoritative plan when returning to the dashboard, overriding a stale Self/family presentation without logout. Hide irrelevant Caretaker Pro choices from patron-account plan changes and redundant plan subtitles. Check capabilities before offering payment/free-switch actions, explaining temporary unavailability inline.
6. Owner confirmed **paid → free → same paid plan restores still-valid paid time without another charge**. Free selection suspends paid features; time continues until the original expiry. Resume does not freeze time, extend expiry, create a purchase or initiate a refund. Expired access needs a new confirmed payment. Server snapshot checks, owner/role checks, row locks, safe retry and refund recalculation remain authoritative. Checkout refuses a second payment for the same preserved active entitlement. Existing reminders/intake/record safeguards remain in force.

`BillingAccessReset` now distinguishes preserved access from historical forfeiture with PreservePaidAccess, PreviousStartDate and ResumedAt. Old rows default to unpreserved; the migration does not invent historical paid grants. Accounts already downgraded by the old path, with no preserved entitlement, need verified payment/prior-grant evidence and a reviewed recovery decision. They must not be promised automatic reconstruction from a missing ledger.

## Staged rollout and acceptance

- Review/apply `2026-12-06-resumable-paid-access.sql` after the India billing/privacy plan-control schema. It adds columns without changing current plans, dates or old payment records. Apply twice in disposable staging and inspect schema drift.
- Review the actual legacy procedure and migration privileges before applying `2026-12-06-monthly-legacy-signup.sql`. It replaces only the future signup routine from the canonical schema; it is not an existing-account date migration. The legacy payment repository also changes future grants to calendar months.
- Deploy the compatible API/worker together, with verified DB TLS and flags initially off. New profile/resume queries require the new columns before PLAN_CONTROLS_ENABLED is enabled. Refund/latest-purchase queries must understand preserved versus forfeited access; do not roll back to a worker that ignores this distinction.
- Coordinate BILLING_INDIA_ENABLED, PLAN_CONTROLS_ENABLED and the new client rollout. Do not blindly enable payments because a catalog check passed. Verify provider permissions/enrolment, RTDN/reconciliation, required schemas, pending/restore flows, receipts and current/older-client compatibility. This billing readiness is separate from the deferred privacy evidence bucket proposal.
- Already-released clients without the new downgrade confirmation cannot be assumed compatible with strict plan controls. Coordinate the store rollout/support messaging; do not silently bypass the warning or discard paid time.
- Check paid→free→resume repeatedly, concurrent retries, preserved expiry, new purchase after actual expiry, refund while free, duplicate checkout refusal and old explicitly forfeited history. Do not refund or create a real charge without specific authorisation.
- On a physical Android phone verify narrow screen/large text/TalkBack, dashboard without the banner, action alignment and loading, selecting only the account's valid plans, native Play purchase/restore and existing care/reminders. Automated renderers do not validate a phone or real billing.
- Publish the matching website/legal notices and build/submit the one consolidated release only after the relevant approval. No new APK/AAB, app install, production configuration change or website publication occurred in this work.

## Evidence

Full synthetic API suite: 182 passed, zero failed/skipped. Full mobile suite: 180 passed in 25 suites. TypeScript passed. Modified mobile sources: zero ESLint errors (six existing registration inline-style warnings). Real SQL checks cover repeated resume without added purchase/time, wrong-owner/plan refusal, expiry, refunded-month removal, reminders unchanged, migration retry and IST calendar-month SQL boundaries. Legacy signup replacement compiles against the canonical schema in the isolated database. No current release phone/payment validation is claimed.

Google prepaid behaviour reference: [Android Developers — prepaid plans](https://developer.android.com/google/play/billing/subscriptions#prepaid-plans). Prepaid plans require top-up rather than automatic renewal; existing-month top-up behaviour must still be verified through the app's native integration.


## Follow-up: clear status and caretaker access

Owner clarified that caretaker accounts must not change plans after login. Change Plan is removed from their hamburger menu and Settings. The screen checks the authenticated server profile before exposing choices/actions, including saved-link navigation. Both the legacy API and new transactional free-switch/checkout paths reject caretaker changes; existing paid-access resume already requires the patron account owner. This does not change caretaker registration, assignments or care logging.

A chosen alternative is labelled **Selected — not yet active**. A failed, cancelled or pending attempt resets selection to the last confirmed current plan. Activation/renewal success is shown only after confirmed server/payment results. Pending payments explicitly say not to pay again; uncertain/network responses offer **Refresh current plan** to read the authoritative result without initiating another payment. The shorter **Check payment** button still uses purchase recovery. No lost-response message claims that the server definitely made no change.

Validation for this follow-up: full mobile suite 189 passed in 25 suites; targeted API permission/payment suite 12 passed. TypeScript and changed-source ESLint checked. These are source/automated checks, not phone, real-payment or production deployment validation. The production billing flags remain unchanged; the compatible rollout and native payment acceptance above remain required.


## Completed simulator/source follow-up

The consolidated simulator review is recorded in `../ELDARA/CONSOLIDATED_RELEASE_CHECKS.md` (Simulator review completed 6 December 2026), with captures/logs in `../output/consolidated-review-2026-12-06/`. Final mobile regression: 197 tests in 26 suites passed. API synthetic/MySQL regression: 186 passed without skips; 13 targeted permission/payment/signup checks repeated successfully after the machine restart. TypeScript and changed-source lint passed without errors or warnings. Native camera, sensors, background delivery and provider checkout are not validated by the layout-only hosts.

A missed consent-based signup branch was also corrected: it previously inserted an unconditional year. It now grants one paid calendar month with IST clamping and leaves free accounts without a paid expiry. SQL integration checks verify the saved values and atomic consent transaction. Existing customer records are untouched.

Known plan-change failures have reason-specific, platform-appropriate guidance. Paid expiry information is also visible on iOS; iOS instructions do not refer to an Android-only payment-status button. The iOS legacy path still refuses same-plan renewal; this source/UI review does not add a new Apple billing implementation or certify an iOS paid release. A no-op selection displays Current plan instead of a disabled payment invitation. Registration plan cards are selectable as a whole, recovery buttons are secondary and separated, and both registration submit paths require both unchecked-by-default consent choices.

The render-error screenshot supplied after the interruption came from the QA-only ScrollView wrapper dropping the static Context required by React Native Modal. That static is now preserved; menu and Terms-dialog rendering were verified again. No production entry imports this fixture. Shared simulator display settings were restored; subsequent narrow/large-text checks use dedicated ELDARA devices.

No AAB/release archive, live deployment, customer plan update, payment or AWS/IAM change was made. Physical-phone/native-payment acceptance and compatible API/schema rollout remain required. Isolated retention staging remains owner-deferred.

Final visual refinement: checked consent controls use a visible tick instead of the older filled-square mark; existing checkbox state/accessibility behaviour is unchanged. Registration address-field stacking styles were named without changing their z-index values. Latest source checks have zero lint errors/warnings and TypeScript passes.

## Live walkthrough: Patron Admin role with a legacy caretaker plan

A narrowly scoped read-only transaction using verified database TLS confirmed the reported review account has one active PTA role mapping but a CT_PRO member-group plan. No clinical records, credentials or authentication codes were retrieved. No saved role, plan or payment was changed. The dashboard correctly used the active account role; Change Plan incorrectly inferred a caretaker identity from either the role or the saved plan code.

The mobile screen now uses roleCode=CT for the caretaker restriction. A patron owner with a legacy CT_PRO plan can view patron choices; an inline explanation preserves the true saved plan and requires the owner's choice/confirmation rather than silently converting the account. Caretaker Pro remains excluded from choices. The legacy API uses the actual role, requires a patron owner, permits the owner to leave an inconsistent legacy plan, and rejects assigning CT_PRO to a patron owner even through an older client. Transactional owner/target-role checks remain in place.

Regression results: 32 mobile plan/dashboard tests and 15 API billing/permission tests passed, including both mobile platforms with PTA+CT_PRO, genuine CT roles with either CT_PRO or PREMIUM, patron-member/unknown-role refusal and an older-client attempt to select CT_PRO. TypeScript and changed-source lint passed. The normal iPhone 16 Pro simulator login with the owner-supplied review credentials reached the corrected screen and displayed patron choices against the real profile; no new plan was selected or submitted. This confirms the local mobile correction, not deployed API behaviour, physical-phone acceptance or a production data repair. Source remains undeployed and no release artifact was built.


## Approved production rollout completed — 6 December 2026

Isolated live-base commits a21f006 and 1630967 deployed registration consent, monthly grants, role restrictions and gated restoration without the unrelated privacy/retention runtime. Three additive tables and the monthly signup routine were applied, preserving all existing account dates and the routine definer. 103 backend tests and live login/configuration checks passed. PLAN_CONTROLS_ENABLED and BILLING_INDIA_ENABLED remain absent/default disabled; activation was not part of this rollout. No Razorpay configuration was changed. Account ending 7890 now reads PTA / STANDARD in both database and profile; this rollout did not modify that record. Full evidence: ../output/plan-registration-rollout-2026-12-06/RESULT.md.
