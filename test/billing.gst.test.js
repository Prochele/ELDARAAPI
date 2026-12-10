const test = require("node:test");
const assert = require("node:assert/strict");
const pricing = require("../src/billing/pricing");
const { createBillingService } = require("../src/billing/service");
const { createBillingWorker } = require("../src/billing/worker");
const d = require("../src/billing/domain");
const q = pricing.quote("799.00");
const snapshot = pricing.snapshot(
  q,
  { CountryCode: "IN", ProvinceName: "Tamil Nadu" },
  { BILLING_SERVICE_SAC: "999999" }
); // Synthetic test code.

test("owner-selected SAC 998439 is recorded in new quotes and GST invoices", () => {
  const selected = pricing.snapshot(
    q,
    { CountryCode: "IN", ProvinceName: "Tamil Nadu" },
    { BILLING_SERVICE_SAC: "998439" }
  );
  pricing.assertInvoiceReady(selected);
  assert.equal(selected.sac, "998439");
  const receipt = pricing.purchasePricing(JSON.stringify(selected), 94282);
  const html = require("../src/utils/email.util").buildPlanInvoiceEmail({
    toEmail: "sample@example.invalid",
    amountPaise: 94282,
    currency: "INR",
    pricing: receipt,
    invoiceNumber: "E2627-000000001",
    paymentDate: "2026-12-10T00:00:00Z",
  }).Message.Body.Html.Data;
  assert.ok(html.includes("SAC: 998439"));
  for (const amount of ["799.00", "71.91", "942.82"])
    assert.ok(html.includes(amount));
  assert.equal(pricing.amounts({ AmountPaise: 79900 }).taxPaise, 0);
  assert.equal(
    pricing.validate({ ...selected, sac: "999999" }).sac,
    "999999"
  ); // Saved invoices retain their original classification.
});

test("base price plus GST is exact in paise and never compounded", () => {
  assert.deepEqual(q, {
    version: pricing.VERSION,
    currency: "INR",
    basePaise: 79900,
    taxRateBps: 1800,
    taxPaise: 14382,
    totalPaise: 94282,
  });
  assert.equal(pricing.quote("0.00").totalPaise, 0);
  for (const invalid of [
    "NaN",
    -1,
    "799.001",
    "1e3",
    "Infinity",
    "9999999999999",
  ])
    assert.throws(() => pricing.quote(invalid));
  assert.throws(
    () =>
      pricing.assertQuote(
        { expectedAmountPaise: 79900, pricingVersion: pricing.VERSION },
        q
      ),
    /review/
  );
  assert.throws(() => pricing.assertQuote({}, q), /review/);
  assert.equal(snapshot.merchant.gstin, "33AAQCP1913L1Z7");
  assert.equal(snapshot.taxType, "CGST_SGST");
  assert.equal(
    pricing.snapshot(q, { CountryCode: "IN", ProvinceName: "Kerala" }).taxType,
    "IGST"
  );
  assert.throws(
    () =>
      pricing.assertInvoiceReady(
        pricing.snapshot(q, { CountryCode: "IN", ProvinceName: "Kerala" }, {})
      ),
    /temporarily unavailable/
  );
  assert.throws(() => pricing.snapshot(q, { CountryCode: "IN" }), /state/);
});

test("historical payments remain untaxed; discounted receipts and cumulative refunds reconcile exactly", () => {
  assert.deepEqual(pricing.amounts({ AmountPaise: 79900 }), {
    basePaise: 79900,
    taxPaise: 0,
    totalPaise: 79900,
  });
  const discounted = pricing.purchasePricing(snapshot, 70000);
  assert.equal(discounted.basePaise + discounted.taxPaise, 70000);
  assert.equal(discounted.totalPaise, 70000);
  let net = 0,
    tax = 0,
    previous = { basePaise: 0, taxPaise: 0 };
  for (const refund of [1, 33333, 50000, 94281, 94282]) {
    const current = pricing.allocate(q, refund);
    net += current.basePaise - previous.basePaise;
    tax += current.taxPaise - previous.taxPaise;
    previous = current;
    assert.equal(net + tax, refund);
  }
  assert.equal(net, 79900);
  assert.equal(tax, 14382);
  assert.throws(() => pricing.validate({ ...q, taxPaise: 1 }, 94282));
});

test("new checkout validates GST total against Play before storing an immutable quote", async () => {
  const previous = {
    billing: process.env.BILLING_INDIA_ENABLED,
    products: process.env.PLAY_BILLING_PRODUCTS,
  };
  process.env.BILLING_INDIA_ENABLED = "true";
  process.env.PLAY_BILLING_PRODUCTS = JSON.stringify({
    PREMIUM: { productId: "premium", basePlanId: "monthly" },
  });
  let saved;
  const r = {
    getAccount: async () => ({
      CountryCode: "IN",
      ProvinceName: "Tamil Nadu",
      RoleCode: "PTA",
      MonthlyPrice: 0,
      MemberGroupID: 1,
    }),
    latest: async () => null,
    createIntent: async (i) => {
      saved = i;
      return {
        ProductID: "premium",
        BasePlanID: "monthly",
        AmountPaise: i.amount,
      };
    },
  };
  const catalog = {
    basePlans: [
      {
        basePlanId: "monthly",
        state: "ACTIVE",
        prepaidBasePlanType: { billingPeriodDuration: "P1M" },
        regionalConfigs: [
          {
            regionCode: "IN",
            newSubscriberAvailability: true,
            price: { currencyCode: "INR", units: "942", nanos: 820000000 },
          },
        ],
      },
    ],
  };
  const service = createBillingService({
    repository: r,
    google: { catalog: async () => catalog },
    plans: {
      getActivePlanById: async () => ({
        PlanID: 3,
        PlanCode: "PREMIUM",
        MonthlyPrice: "799.00",
      }),
    },
    env: { BILLING_SERVICE_SAC: "999999" },
  });
  const payload = {
    planId: 3,
    expectedAmountPaise: 94282,
    pricingVersion: pricing.VERSION,
  };
  try {
    const result = await service.createIntent(payload, 1);
    assert.equal(result.amountPaise, 94282);
    assert.equal(saved.pricing.basePaise, 79900);
    assert.equal(result.pricing.taxPaise, 14382);
    saved = null;
    catalog.basePlans[0].regionalConfigs[0].price.units = "799";
    await assert.rejects(service.createIntent(payload, 1), /price/i);
    assert.equal(saved, null);
  } finally {
    for (const [key, value] of Object.entries({
      BILLING_INDIA_ENABLED: previous.billing,
      PLAY_BILLING_PRODUCTS: previous.products,
    }))
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
  }
});

test("Razorpay external reporting separates GST from base price; refund deltas include both", async () => {
  const i = {
    IntentID: "intent",
    AmountPaise: 94282,
    PricingJSON: snapshot,
    UserID: 1,
    ProviderOrderID: "order",
    ExternalToken: "external",
  };
  let applied;
  const service = createBillingService({
    repository: {
      getAccount: async () => ({ ProvinceName: "Kerala" }),
      apply: async (_id, value) => {
        applied = value;
      },
    },
    google: {},
    plans: {},
  });
  await service.applyRazorpay(i, {
    id: "payment",
    order_id: "order",
    amount: 94282,
    currency: "INR",
    status: "captured",
    created_at: 1796860800,
  });
  assert.equal(
    applied.externalBody.originalPreTaxAmount.priceMicros,
    "799000000"
  );
  assert.equal(applied.externalBody.originalTaxAmount.priceMicros, "143820000");
  assert.equal(
    applied.externalBody.userTaxAddress.administrativeArea,
    "TAMIL NADU"
  ); // Uses the immutable quote, even if the profile address changed.
  const requests = [];
  const worker = createBillingWorker({
    repository: { query: async () => [] },
    google: { refund: async (_id, body) => requests.push(body) },
  });
  await worker.report({
    ...i,
    ReportState: "SENT",
    RefundAmountPaise: 33333,
    ReportedRefundPaise: 1,
  });
  const partial = requests[0].partialRefund;
  assert.equal(
    Number(partial.refundPreTaxAmount.priceMicros) +
      Number(partial.refundTaxAmount.priceMicros),
    33332 * 10000
  );
});

test("invoice rendering uses recorded GST, confirmed SAC and state split without sending email", () => {
  const render = require("../src/utils/email.util").buildPlanInvoiceEmail;
  const invoice = {
    toEmail: "test@example.invalid",
    amountPaise: 94282,
    currency: "INR",
    pricing: snapshot,
    invoiceNumber: "E2627-000000001",
    paymentDate: "2026-12-10T00:00:00Z",
  };
  const html = render(invoice).Message.Body.Html.Data;
  for (const text of [
    "799.00",
    "71.91",
    "942.82",
    "CGST (9%)",
    "SGST (9%)",
    "33AAQCP1913L1Z7",
    "999999",
    "Tax Invoice",
  ])
    assert.ok(html.includes(text), text);
  const interstate = render({
    ...invoice,
    pricing: { ...snapshot, taxType: "IGST" },
  }).Message.Body.Html.Data;
  assert.ok(interstate.includes("IGST (18%)"));
  assert.ok(interstate.includes("143.82"));
  const legacy = render({ ...invoice, pricing: null, amountPaise: 79900 })
    .Message.Body.Html.Data;
  assert.ok(!legacy.includes("GSTIN"));
  assert.ok(!legacy.includes("Tax Invoice"));
});


test("GST checkout preconditions return actionable HTTP errors instead of internal-server errors", () => {
  assert.throws(() => pricing.assertQuote({}, q), e => e.status === 409 && /update ELDARA/.test(e.message));
  assert.throws(() => pricing.assertQuote({ pricingVersion: pricing.VERSION, expectedAmountPaise: 79900 }, q), e => e.status === 409 && /review/.test(e.message));
  assert.throws(() => pricing.assertInvoiceReady({ sac: null }), e => e.status === 503);
  assert.throws(() => pricing.snapshot(q, { CountryCode: 'IN' }), e => e.status === 400);
});
