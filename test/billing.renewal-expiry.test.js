const test = require('node:test');
const assert = require('node:assert/strict');
const d = require('../src/billing/domain');
const { createBillingService } = require('../src/billing/service');

test('new checkout is rejected until the exact paid expiry, with an Indian expiry date', () => {
  const account = { MonthlyPrice: 799, PlanEndDate: '2030-12-31T18:30:00Z' };
  assert.throws(() => d.assertRenewalAllowed(account, new Date('2030-12-31T18:29:59Z')),
    e => e.status === 409 && /01-01-2031.*No payment is needed/.test(e.message));
  assert.doesNotThrow(() => d.assertRenewalAllowed(account, new Date(account.PlanEndDate)));
  assert.doesNotThrow(() => d.assertRenewalAllowed({ monthlyPrice: 0, planEndDate: null }));
  for (const value of [null, 'invalid']) assert.throws(() => d.assertRenewalAllowed({ MonthlyPrice: 799, PlanEndDate: value }), /could not be confirmed/);
});

test('active Premium cannot create an intent, query a provider, or reopen an older Razorpay order', async () => {
  const previous = process.env.BILLING_INDIA_ENABLED;
  const products = process.env.PLAY_BILLING_PRODUCTS;
  process.env.BILLING_INDIA_ENABLED = 'true';
  process.env.PLAY_BILLING_PRODUCTS = JSON.stringify({ PREMIUM: { productId: 'premium', basePlanId: 'monthly' } });
  const account = { CountryCode: 'IN', RoleCode: 'PTA', MonthlyPrice: 799, PlanEndDate: '2099-01-01T00:00:00Z' };
  const repository = {
    getAccount: async () => account,
    createIntent: () => assert.fail('must not create another intent'),
    latest: () => assert.fail('must not query another purchase'),
    withLock: async (_id, fn) => fn(),
    getIntent: async () => ({ UserID: 1, SecretHash: d.hash('secret'), State: 'CREATED', ProviderOrderID: 'earlier-order' }),
  };
  const service = createBillingService({ repository,
    google: { catalog: () => assert.fail('must not contact Google') },
    fetcher: () => assert.fail('must not contact Razorpay'),
    plans: { getActivePlanById: async () => ({ PlanID: 3, PlanCode: 'PREMIUM', MonthlyPrice: 799 }) },
  });
  try {
    await assert.rejects(service.createIntent({ planId: 3 }, 1), /active until/);
    await assert.rejects(service.startRazorpay('old-intent', 'secret', 'external'), /active until/);
  } finally {
    if (previous === undefined) delete process.env.BILLING_INDIA_ENABLED; else process.env.BILLING_INDIA_ENABLED = previous;
    if (products === undefined) delete process.env.PLAY_BILLING_PRODUCTS; else process.env.PLAY_BILLING_PRODUCTS = products;
  }
});
