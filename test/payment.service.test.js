const test = require('node:test');
const assert = require('node:assert/strict');

process.env.RAZORPAY_KEY_ID = 'test_key';
process.env.RAZORPAY_KEY_SECRET = 'test_secret';
process.env.RAZORPAY_CURRENCY = 'INR';

const planRepository = require('../src/repositories/plan.repository');
const paymentRepository = require('../src/repositories/payment.repository');
const paymentService = require('../src/services/payment.service');

test('createRazorpayOrder adds GST once to the reviewed PlanMaster base price', async () => {
  const originalGetPlan = planRepository.getActivePlanById;
  const originalCreateTransaction = paymentRepository.createTransaction;
  const originalFetch = global.fetch;
  const originalAddress = paymentRepository.getBillingAddress;
  const originalSAC = process.env.BILLING_SERVICE_SAC;
  process.env.BILLING_SERVICE_SAC = '999999'; // Synthetic test classification only.
  paymentRepository.getBillingAddress = async () => ({ CountryCode: 'IN', ProvinceName: 'Tamil Nadu' });
  let razorpayPayload;

  planRepository.getActivePlanById = async () => ({
    PlanID: 3,
    PlanCode: 'PREMIUM',
    PlanName: 'Premium',
    MonthlyPrice: '799.00',
  });
  paymentRepository.createTransaction = async () => 42;
  global.fetch = async (url, options) => {
    razorpayPayload = JSON.parse(options.body);
    return {
      ok: true,
      json: async () => ({ id: 'order_test', amount: 94282, currency: 'INR' }),
    };
  };

  try {
    const order = await paymentService.createRazorpayOrder({ planId: 3, expectedAmountPaise: 94282, pricingVersion: require('../src/billing/pricing').VERSION });

    assert.equal(razorpayPayload.amount, 94282);
    assert.equal(razorpayPayload.notes.planId, '3');
    assert.equal(order.amount, 94282);
    assert.equal(order.paymentTransactionId, 42);
  } finally {
    planRepository.getActivePlanById = originalGetPlan;
    paymentRepository.createTransaction = originalCreateTransaction;
    global.fetch = originalFetch;
    paymentRepository.getBillingAddress = originalAddress;
    if (originalSAC === undefined) delete process.env.BILLING_SERVICE_SAC; else process.env.BILLING_SERVICE_SAC = originalSAC;
  }
});

test('authenticated legacy checkout rejects an active paid plan before contacting Razorpay', async () => {
  const accountRepository = require('../src/repositories/account.repository');
  const original = accountRepository.getProfile;
  const originalFetch = global.fetch;
  accountRepository.getProfile = async () => ({ monthlyPrice: 799, planEndDate: '2099-01-01T00:00:00Z' });
  global.fetch = async () => assert.fail('must not create an order');
  try {
    await assert.rejects(paymentService.createRazorpayOrder({ planId: 3 }, 1), /active until.*No payment is needed/);
  } finally { accountRepository.getProfile = original; global.fetch = originalFetch; }
});
