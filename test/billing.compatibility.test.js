const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

test('disabled billing leaves existing family writes and patron creation unrestricted', async () => {
  const before = process.env.BILLING_INDIA_ENABLED;
  process.env.BILLING_INDIA_ENABLED = 'false';
  try {
    const { requirePaidAccess, assertPaidFamilyWrite } = require('../src/billing/access');
    let continued = false;
    await requirePaidAccess({ user: { UserID: 1 } }, {
      status() { throw new Error('Existing requests must not be blocked'); },
    }, () => { continued = true; });
    assert.equal(continued, true);
    await assertPaidFamilyWrite({ query() { throw new Error('Disabled billing must not query or change data'); } },
      { UserID: 1, RoleCode: 'PTA' }, 2);
    assert.equal(require('../src/billing/worker').startBillingWorker(), undefined);
  } finally {
    if (before === undefined) delete process.env.BILLING_INDIA_ENABLED;
    else process.env.BILLING_INDIA_ENABLED = before;
  }
});

const controllerFor = (enabled, result) => {
  const exports = {};
  const sources = {
    '../services/otp.service': { verifyOtp: async () => result },
    '../utils/response.util': require('../src/utils/response.util'),
    '../billing/domain': { enabled: () => enabled },
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../src/controllers/otp.controller.js'), 'utf8'), {
    exports,
    require: (name) => {
      assert.ok(Object.hasOwn(sources, name), `Unexpected dependency: ${name}`);
      return sources[name];
    },
  });
  return exports;
};
const invoke = async (enabled, result) => {
  let status, payload;
  const response = { status(value) { status = value; return this; }, json(value) { payload = value; return this; } };
  await controllerFor(enabled, result).verifyOtp({ body: {} }, response, (error) => { throw error; });
  return { status, payload };
};

test('disabled billing preserves the complete existing OTP response contract', async () => {
  for (const IsValid of [0, 1]) {
    const result = { IsValid, Message: IsValid ? 'Verified' : 'Invalid OTP' };
    const actual = await invoke(false, result);
    assert.equal(actual.status, 200);
    assert.equal(actual.payload.success, true);
    assert.deepEqual(actual.payload.message, result);
    assert.equal(actual.payload.data, null);
  }
});

test('enabled billing exposes verified contact proof and rejects invalid OTP', async () => {
  const valid = { IsValid: 1, Message: 'Verified', billingProof: 'signed-proof' };
  const result = await invoke(true, valid);
  assert.equal(result.status, 200);
  assert.equal(result.payload.data.billingProof, 'signed-proof');
  const invalid = await invoke(true, { IsValid: 0, Message: 'Invalid OTP' });
  assert.equal(invalid.status, 400);
  assert.equal(invalid.payload.success, false);
});
