const test = require('node:test');
const assert = require('node:assert/strict');
const d = require('../src/billing/domain');
const { createBillingService } = require('../src/billing/service');

const setup = ({ payments = [], playState = 'SUBSCRIPTION_STATE_ACTIVE' } = {}) => {
  const i = { IntentID: 'signup-intent', SecretHash: d.hash('secret'), AccountID: 'account',
    ProductID: 'premium', BasePlanID: 'monthly', AmountPaise: 79900,
    State: 'CREATED', ProviderOrderID: 'original-order',
    SignupJSON: JSON.stringify({ mobileNumber: '9000000000', emailId: 'sample@example.invalid' }) };
  const calls = [], sent = [], verified = [];
  let receipt = null, grants = 0;
  const r = {
    getIntent: async () => i, applied: async () => receipt,
    getAccount: async () => ({ MobileNumber: '9000000000', ProvinceName: 'Tamil Nadu' }),
    geoForSignup: async () => ({ ProvinceName: 'Tamil Nadu' }), query: async () => [],
    apply: async () => { grants++; receipt = { PurchaseID: 'purchase', UserID: 20, MemberGroupID: 10 }; i.State = 'APPLIED'; i.SignupJSON = null; i.UserID = 20; return receipt; },
  };
  const otpService = {
    generateOtp: async body => { sent.push(body); return { message: 'Sent' }; },
    verifyOtp: async body => { verified.push(body); return { IsValid: body.otp === '123456' ? 1 : 0 }; },
  };
  const google = {
    purchase: async () => ({ regionCode: 'IN', subscriptionState: playState,
      externalAccountIdentifiers: { obfuscatedExternalAccountId: 'account', obfuscatedExternalProfileId: 'signup-intent' },
      lineItems: [{ productId: 'premium', offerDetails: { basePlanId: 'monthly' }, prepaidPlan: {},
        expiryTime: '2035-01-01', latestSuccessfulOrderId: 'GPA.fixture' }] }),
    catalog: async () => ({ basePlans: [{ basePlanId: 'monthly', state: 'ACTIVE',
      prepaidBasePlanType: { billingPeriodDuration: 'P1M' }, regionalConfigs: [{ regionCode: 'IN',
        newSubscriberAvailability: true, price: { currencyCode: 'INR', units: '799' } }] }] }),
    order: async () => ({ purchaseToken: 'token', state: 'PROCESSED', createTime: '2026-12-09T06:30:00Z',
      total: { currencyCode: 'INR', units: '799' } }), acknowledge: async () => {},
  };
  const service = createBillingService({ repository: r, google, plans: {}, otpService,
    env: { RAZORPAY_KEY_ID: 'fixture', RAZORPAY_KEY_SECRET: 'fixture', BILLING_CONTACT_SECRET: process.env.BILLING_CONTACT_SECRET },
    fetcher: async (url, options) => { calls.push({ url, method: options.method }); return { ok: true, json: async () => ({ items: payments }) }; },
  });
  return { service, i, r, google, calls, sent, verified, get grants() { return grants; } };
};
const withSecret = async fn => {
  const previous = process.env.BILLING_CONTACT_SECRET;
  process.env.BILLING_CONTACT_SECRET = 'synthetic-registration-proof-secret-1234567890';
  try { await fn(); } finally {
    if (previous === undefined) delete process.env.BILLING_CONTACT_SECRET;
    else process.env.BILLING_CONTACT_SECRET = previous;
  }
};
test('recovery OTP is bound to the saved registration mobile and secret, including an already-created account', async () => withSecret(async () => {
  const x = setup();
  await assert.rejects(x.service.sendRegistrationRecoveryOtp('signup-intent', 'wrong', '9000000000'), e => e.status === 404);
  await assert.rejects(x.service.sendRegistrationRecoveryOtp('signup-intent', 'secret', '9000000001'), e => e.status === 403);
  assert.equal(x.sent.length, 0);
  await x.service.sendRegistrationRecoveryOtp('signup-intent', 'secret', '9000000000');
  assert.deepEqual(x.sent[0], { contactType: 'MOBILE', contactValue: '+919000000000', validateUnique: false });
  x.i.State = 'APPLIED'; x.i.SignupJSON = null; x.i.UserID = 20;
  await x.service.sendRegistrationRecoveryOtp('signup-intent', 'secret', '9000000000');
  assert.equal(x.sent.length, 2);
}));
test('invalid OTP cannot issue a proof, and payment recovery remains available while new checkout is disabled', async () => withSecret(async () => {
  const x = setup(), before = process.env.BILLING_INDIA_ENABLED;
  process.env.BILLING_INDIA_ENABLED = 'false';
  try {
    await assert.rejects(x.service.verifyRegistrationRecoveryOtp('signup-intent', 'secret', '9000000000', '000000'), /invalid or expired/);
    const result = await x.service.verifyRegistrationRecoveryOtp('signup-intent', 'secret', '9000000000', '123456');
    d.verifyContact(result.mobileProof, 'MOBILE', '9000000000');
  } finally { if (before === undefined) delete process.env.BILLING_INDIA_ENABLED; else process.env.BILLING_INDIA_ENABLED = before; }
}));
test('wrong, forged and expired mobile proofs cannot query payment or reveal completed account details', async () => withSecret(async () => {
  const x = setup();
  x.r.applied = async () => ({ PurchaseID: 'already-paid', UserID: 20, MemberGroupID: 10 });
  for (const proof of ['', 'forged', d.contactProof('MOBILE', '9000000001'), d.contactProof('MOBILE', '9000000000', Date.now() - 3600001)]) {
    await assert.rejects(x.service.recoverRegistration('signup-intent', 'secret', '9000000000', proof), e => e.status === 403);
  }
  assert.equal(x.calls.length, 0); assert.equal(x.grants, 0);
  const result = await x.service.recoverRegistration('signup-intent', 'secret', '9000000000', d.contactProof('MOBILE', '9000000000'));
  assert.deepEqual(result, { completed: true, PurchaseID: 'already-paid' });
}));
test('Razorpay captured payment finishes registration once; repeats neither charge nor grant again', async () => withSecret(async () => {
  const x = setup({ payments: [{ id: 'pay-fixture', order_id: 'original-order', status: 'captured',
    amount: 79900, currency: 'INR', created_at: 1796797800 }] });
  const proof = d.contactProof('MOBILE', '9000000000');
  const a = await x.service.recoverRegistration('signup-intent', 'secret', '9000000000', proof);
  const b = await x.service.recoverRegistration('signup-intent', 'secret', '9000000000', proof);
  assert.deepEqual(a, { completed: true, PurchaseID: 'purchase' }); assert.deepEqual(a, b);
  assert.equal(x.grants, 1); assert.equal(x.calls.length, 1);
  assert.equal(x.calls[0].method, 'GET');
}));
test('only failed or unstarted provider attempts permit retry; authorized and unknown statuses remain pending', async () => {
  for (const [payments, retryable] of [
    [[], true], [[{ status: 'failed' }], true], [[{ status: 'authorized' }], false],
    [[{ status: 'created' }], false], [[{ status: 'unknown' }], false],
    [[{ status: 'failed' }, { status: 'authorized' }], false],
  ]) {
    const x = setup({ payments });
    const result = await x.service.recover('signup-intent', 'secret');
    assert.equal(result.retryable, retryable); assert.equal(result.completed, false); assert.equal(x.grants, 0);
    assert.deepEqual(x.calls.map(c => c.method), ['GET']);
  }
});
test('pending Play payment cannot activate registration; matching completed Play payment can be recovered', async () => withSecret(async () => {
  const proof = d.contactProof('MOBILE', '9000000000');
  const pending = setup({ playState: 'SUBSCRIPTION_STATE_PENDING' });
  const result = await pending.service.recoverRegistration('signup-intent', 'secret', '9000000000', proof, 'token');
  assert.deepEqual(result, { completed: false, state: 'PENDING', retryable: false }); assert.equal(pending.grants, 0);
  const paid = setup();
  assert.deepEqual(await paid.service.recoverRegistration('signup-intent', 'secret', '9000000000', proof, 'token'),
    { completed: true, PurchaseID: 'purchase' });
  assert.equal(paid.grants, 1);
}));

test('HTTP recovery routes carry mobile verification through to provider confirmation without signup or checkout', async () => withSecret(async () => {
  const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
  const express = require('express'), x = setup();
  const module = { exports: {} };
  const dependencies = {
    express, 'express-rate-limit': require('express-rate-limit'),
    '../config/db': {}, '../middlewares/session.middleware': (_req, _res, next) => next(),
    './domain': d, './google': { createGoogleClient: () => x.google },
    './repository': { createBillingRepository: () => x.r },
    './service': { createBillingService: () => x.service }, '../repositories/plan.repository': {},
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../src/billing/routes.js'), 'utf8'), {
    module, require: name => { assert.ok(Object.hasOwn(dependencies, name), name); return dependencies[name]; },
  });
  const app = express(); app.use(express.json()); app.use('/billing', module.exports.router);
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const post = async (suffix, body) => {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/billing/intents/signup-intent/${suffix}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    return { status: response.status, data: await response.json() };
  };
  try {
    const base = { secret: 'secret', mobileNumber: '9000000000' };
    assert.equal((await post('registration-otp', { ...base, mobileNumber: '9000000001' })).status, 403);
    assert.equal(x.sent.length, 0);
    assert.equal((await post('registration-otp', base)).status, 200);
    assert.equal((await post('registration-otp/verify', { ...base, otp: '000000' })).status, 400);
    const verified = await post('registration-otp/verify', { ...base, otp: '123456' });
    assert.equal(verified.status, 200); assert.ok(verified.data.data.mobileProof);
    assert.equal((await post('registration-recover', base)).status, 403);
    const checked = await post('registration-recover', { ...base, mobileProof: verified.data.data.mobileProof });
    assert.equal(checked.status, 200); assert.equal(checked.data.data.completed, false);
    assert.equal(checked.data.data.retryable, true); assert.equal(x.grants, 0);
    assert.deepEqual(x.calls.map(c => c.method), ['GET']);
  } finally { await new Promise(resolve => server.close(resolve)); }
}));
test('a lost cancellation response can still be checked after personal signup details were erased', async () => withSecret(async () => {
  const x = setup(), email = 'sample@example.invalid', mobile = '9000000000';
  x.i.AccountID = require('node:crypto').createHmac('sha256', process.env.BILLING_CONTACT_SECRET)
    .update(`${email}:${mobile}`).digest('hex');
  x.i.State = 'CANCELLED'; x.i.SignupJSON = null;
  await assert.rejects(x.service.sendRegistrationRecoveryOtp('signup-intent', 'secret', '9000000001', email), /needs support/);
  await x.service.sendRegistrationRecoveryOtp('signup-intent', 'secret', mobile, email);
  const proof = d.contactProof('MOBILE', mobile);
  assert.deepEqual(await x.service.recoverRegistration('signup-intent', 'secret', mobile, proof, undefined, email),
    { completed: false, cancelled: true });
  assert.equal(x.grants, 0); assert.equal(x.calls.length, 0);
}));
