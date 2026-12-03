const test = require("node:test");
const assert = require("node:assert/strict");
const d = require("../src/billing/domain");
test("monthly renewal clamps month end using India calendar dates", () => {
  assert.equal(
    d.addMonth("2027-01-31T18:00:00+05:30").toISOString(),
    "2027-02-28T12:30:00.000Z"
  );
  assert.equal(
    d.addMonth("2028-01-31T18:00:00+05:30").toISOString(),
    "2028-02-29T12:30:00.000Z"
  );
  assert.equal(
    d.addMonth("2026-12-31T23:45:00+05:30").toISOString(),
    "2027-01-31T18:15:00.000Z"
  );
});
test("early renewal extends granted access, late renewal starts from payment", () => {
  assert.equal(
    d.renewalEnd("2027-03-10T00:00:00Z", "2027-03-07T00:00:00Z").toISOString(),
    "2027-04-10T00:00:00.000Z"
  );
  assert.equal(
    d.renewalEnd("2027-03-10T00:00:00Z", "2027-03-15T00:00:00Z").toISOString(),
    "2027-04-15T00:00:00.000Z"
  );
  assert.equal(
    d.renewalEnd("2027-12-10T00:00:00Z", "2026-12-15T00:00:00Z").toISOString(),
    "2028-01-10T00:00:00.000Z"
  );
});
test("expiry restricts paid entitlement, preserves the recorded plan and free accounts", () => {
  const p = d.planStatus(
    {
      planCode: "PREMIUM",
      monthlyPrice: 799,
      planEndDate: "2026-12-01T00:00:00Z",
    },
    new Date("2026-12-02")
  );
  assert.equal(p.planExpired, true);
  assert.equal(p.effectivePlanCode, "BASIC");
  assert.equal(p.planCode, "PREMIUM");
  assert.equal(p.autoRenewal, false);
  assert.equal(
    d.planStatus({
      planCode: "BASIC",
      monthlyPrice: 0,
      planEndDate: "2020-01-01",
    }).planExpired,
    false
  );
});
test("contact proof rejects forged, expired and changed identity", () => {
  process.env.BILLING_CONTACT_SECRET =
    "unit-test-secret-at-least-32-characters";
  const proof = d.contactProof("EMAIL", "USER@EXAMPLE.COM", 1000);
  assert.doesNotThrow(() =>
    d.verifyContact(proof, "EMAIL", "user@example.com", 2000)
  );
  assert.throws(() =>
    d.verifyContact(proof, "EMAIL", "other@example.com", 2000)
  );
  assert.throws(() =>
    d.verifyContact(proof + "x", "EMAIL", "user@example.com", 2000)
  );
  assert.throws(() =>
    d.verifyContact(proof, "EMAIL", "user@example.com", 3601000)
  );
  const phone = d.contactProof("MOBILE", "+919000000000", 1000);
  assert.doesNotThrow(() =>
    d.verifyContact(phone, "MOBILE", "9000000000", 2000)
  );
});
const intent = {
  ProductID: "eldara_premium",
  BasePlanID: "monthly-prepaid",
  AccountID: "account1",
};
const purchase = () => ({
  regionCode: "IN",
  subscriptionState: "SUBSCRIPTION_STATE_ACTIVE",
  externalAccountIdentifiers: { obfuscatedExternalAccountId: "account1" },
  lineItems: [
    {
      productId: "eldara_premium",
      offerDetails: { basePlanId: "monthly-prepaid" },
      prepaidPlan: {},
      expiryTime: "2030-01-01",
      latestSuccessfulOrderId: "GPA.test",
    },
  ],
});
test("only a completed Indian prepaid purchase for this account can grant access", () => {
  assert.doesNotThrow(() => d.validatePlay(purchase(), intent));
  for (const change of [
    (p) => (p.regionCode = "ID"),
    (p) => (p.subscriptionState = "SUBSCRIPTION_STATE_PENDING"),
    (p) => (p.externalAccountIdentifiers.obfuscatedExternalAccountId = "other"),
    (p) => (p.lineItems[0].expiryTime = "2020-01-01"),
    (p) => (p.lineItems[0].offerDetails.basePlanId = "yearly"),
    (p) => (p.lineItems[0].autoRenewingPlan = { autoRenewEnabled: true }),
  ]) {
    const p = purchase();
    change(p);
    assert.throws(() => d.validatePlay(p, intent));
  }
});

test("Google catalog must match the approved monthly manual-renewal price", () => {
  const catalog = {
    basePlans: [
      {
        basePlanId: "monthly-prepaid",
        state: "ACTIVE",
        prepaidBasePlanType: { billingPeriodDuration: "P1M" },
        regionalConfigs: [
          {
            regionCode: "IN",
            newSubscriberAvailability: true,
            price: { currencyCode: "INR", units: "799" },
          },
        ],
      },
    ],
  };
  assert.doesNotThrow(() =>
    d.validateCatalog(catalog, {
      BasePlanID: "monthly-prepaid",
      AmountPaise: 79900,
    })
  );
  catalog.basePlans[0].prepaidBasePlanType.billingPeriodDuration = "P1Y";
  assert.throws(() =>
    d.validateCatalog(catalog, {
      BasePlanID: "monthly-prepaid",
      AmountPaise: 79900,
    })
  );
});
