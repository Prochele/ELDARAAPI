const test = require("node:test");
const assert = require("node:assert/strict");
const { createBillingService } = require("../src/billing/service");
const d = require("../src/billing/domain");
const intent = {
  IntentID: "intent1",
  SecretHash: d.hash("secret"),
  ProductID: "premium",
  BasePlanID: "monthly",
  AccountID: "acct",
  AmountPaise: 79900,
  ProviderOrderID: "order1",
  ExternalToken: "external",
  UserID: 1,
};
const setup = () => {
  const applied = [];
  const r = {
    getIntent: async () => intent,
    applied: async () => null,
    getAccount: async () => ({ ProvinceName: "Tamil Nadu" }),
    query: async () => [],
    apply: async (id, p) => {
      applied.push(p);
      return { IntentID: id };
    },
  };
  const google = {
    catalog: async () => ({
      basePlans: [
        {
          basePlanId: "monthly",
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
    }),
    purchase: async () => ({
      regionCode: "IN",
      subscriptionState: "SUBSCRIPTION_STATE_ACTIVE",
      externalAccountIdentifiers: { obfuscatedExternalAccountId: "acct" },
      lineItems: [
        {
          productId: "premium",
          offerDetails: { basePlanId: "monthly" },
          prepaidPlan: {},
          expiryTime: "2030-01-01",
          latestSuccessfulOrderId: "GPA.test",
        },
      ],
    }),
    order: async () => ({
      purchaseToken: "token1",
      state: "PROCESSED",
      createTime: "2026-12-03T01:00:00Z",
      total: { currencyCode: "INR", units: "799", nanos: 0 },
    }),
    acknowledge: async () => {},
  };
  const service = createBillingService({ repository: r, google, plans: {} });
  return { service, r, google, applied };
};
test("Play receipt is verified and acknowledged before returning successful access", async () => {
  const { service, applied } = setup();
  await service.completePlay("intent1", "secret", "token1");
  assert.equal(applied.length, 1);
  assert.equal(applied[0].provider, "PLAY");
  assert.equal(applied[0].orderId, "GPA.test");
});
test("wrong order token or amount cannot activate a plan", async () => {
  for (const change of [
    (o) => (o.purchaseToken = "other"),
    (o) => (o.total.units = "800"),
    (o) => (o.total.currencyCode = "USD"),
    (o) => (o.state = "PENDING"),
  ]) {
    const { service, google, applied } = setup();
    const original = google.order;
    google.order = async () => {
      const o = await original();
      change(o);
      return o;
    };
    await assert.rejects(service.completePlay("intent1", "secret", "token1"));
    assert.equal(applied.length, 0);
  }
});
test("a different checkout secret is rejected before contacting Google", async () => {
  const { service, google } = setup();
  google.purchase = () => {
    throw new Error("should not call");
  };
  await assert.rejects(
    service.completePlay("intent1", "wrong", "token1"),
    /session/
  );
});
test("retrying a completed intent never grants another month", async () => {
  const { service, r, applied } = setup();
  r.applied = async () => ({ PurchaseID: "existing" });
  assert.equal(
    (await service.completePlay("intent1", "secret", "token1")).PurchaseID,
    "existing"
  );
  assert.equal(applied.length, 0);
});
test("Razorpay needs captured payment, exact amount, INR and the correct order", async () => {
  const valid = {
    id: "pay1",
    order_id: "order1",
    status: "captured",
    amount: 79900,
    currency: "INR",
    created_at: 1796259600,
  };
  for (const change of [
    (p) => (p.status = "authorized"),
    (p) => (p.order_id = "other"),
    (p) => (p.amount = 1),
    (p) => (p.currency = "USD"),
  ]) {
    const { service, applied } = setup();
    const p = { ...valid };
    change(p);
    await assert.rejects(service.applyRazorpay(intent, p));
    assert.equal(applied.length, 0);
  }
  const { service, applied } = setup();
  await service.applyRazorpay(intent, valid);
  assert.equal(
    applied[0].externalBody.recurringTransaction.externalSubscription
      .subscriptionType,
    "PREPAID"
  );
  assert.equal(
    applied[0].externalBody.userTaxAddress.administrativeArea,
    "TAMIL NADU"
  );
  assert.equal(
    applied[0].externalBody.originalPreTaxAmount.priceMicros,
    "799000000"
  );
});
test("an acknowledgement outage does not ask a paid customer to pay again", async () => {
  const { service, google, applied } = setup();
  google.acknowledge = async () => {
    throw new Error("outage");
  };
  await service.completePlay("intent1", "secret", "token1");
  assert.equal(applied.length, 1);
});

test("Google-authorized discount keeps the approved base price and records the actual payment", async () => {
  const { service, google, applied } = setup();
  const original = google.order;
  google.order = async () => ({
    ...(await original()),
    total: { currencyCode: "INR", units: "700" },
  });
  await service.completePlay("intent1", "secret", "token1");
  assert.equal(applied[0].amountPaise, 70000);
});

test("Razorpay order creation recovers an existing receipt after a response was lost", async () => {
  process.env.BILLING_INDIA_ENABLED = "true";
  const requests = [];
  const r = {
    getIntent: async () => ({
      ...intent,
      ProviderOrderID: null,
      ExpiresAt: new Date("2030-01-01"),
    }),
    withLock: async (id, fn) => fn(),
    getAccount: async () => ({ MonthlyPrice: 0 }),
    attachRazorpay: async () => ({
      ...intent,
      ProviderOrderID: "recovered-order",
    }),
  };
  const service = createBillingService({
    repository: r,
    google: {},
    plans: {},
    env: { RAZORPAY_KEY_ID: "test", RAZORPAY_KEY_SECRET: "test" },
    fetcher: async (url, options) => {
      requests.push(options.method);
      return {
        ok: true,
        json: async () => ({
          items: [
            {
              id: "recovered-order",
              receipt: "intent1",
              amount: 79900,
              currency: "INR",
            },
          ],
        }),
      };
    },
  });
  try {
    const order = await service.startRazorpay("intent1", "secret", "external");
    assert.equal(order.orderId, "recovered-order");
    assert.deepEqual(requests, ["GET"]);
  } finally {
    delete process.env.BILLING_INDIA_ENABLED;
  }
});

test('preserved unexpired access blocks a second checkout for the same paid plan',async()=>{
  const before={billing:process.env.BILLING_INDIA_ENABLED,plans:process.env.PLAN_CONTROLS_ENABLED,products:process.env.PLAY_BILLING_PRODUCTS};
  Object.assign(process.env,{BILLING_INDIA_ENABLED:'true',PLAN_CONTROLS_ENABLED:'true',PLAY_BILLING_PRODUCTS:JSON.stringify({PREMIUM:{productId:'premium',basePlanId:'monthly'}})});
  let checkoutCreated=false;
  const r={getAccount:async()=>({CountryCode:'IN',RoleCode:'PTA',MemberGroupID:1,PlanID:1,MonthlyPrice:0}),
    query:async()=>[[{planId:3,planCode:'PREMIUM',planName:'Premium',expiresAt:'2030-01-01T00:00:00Z'}]],
    createIntent:async()=>{checkoutCreated=true;}};
  const google={catalog:async()=>({basePlans:[{basePlanId:'monthly',state:'ACTIVE',prepaidBasePlanType:{billingPeriodDuration:'P1M'},regionalConfigs:[{regionCode:'IN',newSubscriberAvailability:true,price:{currencyCode:'INR',units:'799'}}]}]})};
  try{await assert.rejects(createBillingService({repository:r,google,plans:{getActivePlanById:async()=>({PlanID:3,PlanCode:'PREMIUM',MonthlyPrice:799})}}).createIntent({planId:3},1),e=>e.status===409&&/Resume/.test(e.message));assert.equal(checkoutCreated,false);}
  finally{for(const [key,value]of Object.entries({BILLING_INDIA_ENABLED:before.billing,PLAN_CONTROLS_ENABLED:before.plans,PLAY_BILLING_PRODUCTS:before.products}))if(value===undefined)delete process.env[key];else process.env[key]=value;}
});


test('logged-in caretaker cannot start a paid-plan checkout', async () => {
  const before = { billing: process.env.BILLING_INDIA_ENABLED, products: process.env.PLAY_BILLING_PRODUCTS };
  process.env.BILLING_INDIA_ENABLED = 'true';
  process.env.PLAY_BILLING_PRODUCTS = JSON.stringify({ PREMIUM: { productId: 'premium', basePlanId: 'monthly' } });
  const { r, google } = setup();
  r.getAccount = async () => ({ CountryCode: 'IN', RoleCode: 'CT', MemberGroupID: 8 });
  r.createIntent = async () => assert.fail('no checkout may be created');
  const service = createBillingService({ repository: r, google, plans: {
    getActivePlanById: async () => ({ PlanID: 3, PlanCode: 'PREMIUM', MonthlyPrice: 799 }),
  } });
  try { await assert.rejects(service.createIntent({ planId: 3 }, 7), e => e.status === 403 && /Caretaker/.test(e.message)); }
  finally {
    for (const [key, value] of Object.entries({ BILLING_INDIA_ENABLED: before.billing, PLAY_BILLING_PRODUCTS: before.products })) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
});
