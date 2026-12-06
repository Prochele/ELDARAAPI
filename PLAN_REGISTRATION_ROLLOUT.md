# Registration and plan compatibility rollout — 6 December 2026

Based on live revision 82db55e; reusable reviewer logins are retained unchanged.

- Validate supplied registration consent independently of in-app privacy request activation. Older clients can still register without inventing historical consent.
- Commit new account, role and explicit consent in one transaction.
- Give future paid legacy signups one calendar month in India time; free signups have no paid expiry. Existing entitlements are preserved.
- Restrict plan changes to appropriate account owners, prevent assigning caretaker plans to patron owners, and prepare paid-to-free restoration of original unexpired access.
- Keep all activation flags and Razorpay credentials unchanged. Plan restoration remains gated by PLAN_CONTROLS_ENABLED; new checkout remains gated by BILLING_INDIA_ENABLED.
- Include only consent and plan-control tables. No privacy request routes, retention workers, AWS infrastructure or existing account corrections are deployed.

Apply migrations/2026-12-06-plan-registration.sql and migrations/2026-12-06-monthly-legacy-signup.sql before the API rollout. Back up the production routine and preserve its definer/grants. Do not apply the unrelated full privacy migrations. Billing base migration is bundled for self-contained disposable tests; it was already present in production.

Validation: backend regression tests, disposable MySQL migration repeatability, consent rollback, legacy/free/monthly registration, concurrent receipt retries, paid-to-free restoration, and refund/expiry behavior. Native payments and physical-phone validation are separate.
