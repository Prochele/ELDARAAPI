const test = require('node:test');
const assert = require('node:assert/strict');
const accounts = require('../src/repositories/account.repository');
const plans = require('../src/repositories/plan.repository');
const service = require('../src/services/account.service');
const { changeToFree } = require('../src/billing/planChanges');

test('caretaker cannot use the legacy plan-change endpoint for free or paid plans', async () => {
  const original = accounts.getProfile, originalPlan = plans.getActivePlanById;
  plans.getActivePlanById = async () => assert.fail('must reject before looking up a target or payment');
  try {
    for (const planCode of ['CT_PRO', 'PREMIUM']) {
      accounts.getProfile = async () => ({ roleCode: 'CT', planCode });
      for (const id of [1, 3, 4]) {
        const result = await service.updatePlan(7, id, 99);
        assert.equal(result.IsSuccess, 0);
        assert.match(result.Message, /Caretaker accounts cannot change plans/);
      }
    }
  } finally { accounts.getProfile = original; plans.getActivePlanById = originalPlan; }
});

test('disabled plan controls cannot bypass preserved-access and patron-selection rules through the legacy endpoint', async () => {
  const original = accounts.getProfile, originalPlan = plans.getActivePlanById, originalUpdate = accounts.updatePlan;
  const originalFlag = process.env.PLAN_CONTROLS_ENABLED;
  process.env.PLAN_CONTROLS_ENABLED = 'false';
  let updates = [];
  plans.getActivePlanById = async () => ({ PlanID: 1, PlanCode: 'BASIC', MonthlyPrice: 0 });
  accounts.updatePlan = async (...args) => { updates.push(args); return { IsSuccess: 1 }; };
  try {
    for (const roleCode of ['PTA', 'PTASelf', 'PTAFamily']) {
      accounts.getProfile = async () => ({ roleCode, planCode: 'CT_PRO' });
      const result = await service.updatePlan(7, 1);
      assert.equal(result.IsSuccess, 0);
      assert.match(result.Message, /not enabled/);
    }
    assert.deepEqual(updates, []);
  } finally {
    accounts.getProfile = original; plans.getActivePlanById = originalPlan; accounts.updatePlan = originalUpdate;
    if (originalFlag === undefined) delete process.env.PLAN_CONTROLS_ENABLED; else process.env.PLAN_CONTROLS_ENABLED = originalFlag;
  }
});

test('Patron Admin cannot select Caretaker Pro, including through an older client', async () => {
  const original = accounts.getProfile, originalPlan = plans.getActivePlanById, originalUpdate = accounts.updatePlan;
  accounts.getProfile = async () => ({ roleCode: 'PTA', planCode: 'PREMIUM' });
  plans.getActivePlanById = async () => ({ PlanID: 4, PlanCode: 'CT_PRO', MonthlyPrice: 0 });
  accounts.updatePlan = async () => assert.fail('must not assign a caretaker plan to a patron owner');
  try {
    const result = await service.updatePlan(7, 4);
    assert.equal(result.IsSuccess, 0);
    assert.match(result.Message, /Caretaker Pro is not available for a Patron Admin/);
  } finally { accounts.getProfile = original; plans.getActivePlanById = originalPlan; accounts.updatePlan = originalUpdate; }
});

test('patron members and unidentified roles cannot change the account owner plan', async () => {
  const original = accounts.getProfile, originalPlan = plans.getActivePlanById;
  plans.getActivePlanById = async () => assert.fail('must reject before plan lookup');
  try {
    for (const roleCode of ['PT', null, 'UNKNOWN']) {
      accounts.getProfile = async () => ({ roleCode, planCode: 'BASIC' });
      const result = await service.updatePlan(7, 1);
      assert.equal(result.IsSuccess, 0);
      assert.match(result.Message, /Only the account owner/);
    }
  } finally { accounts.getProfile = original; plans.getActivePlanById = originalPlan; }
});

test('transactional free-plan changes reject caretakers before any plan mutation', async () => {
  let rolledBack = false, released = false;
  const c = { beginTransaction: async () => {},
    query: async sql => { if(sql.startsWith('SET TRANSACTION')) return [[]]; assert.match(sql, /FROM UserMaster/); return [[{ MemberGroupID: 8, RoleCode: 'CT' }]]; },
    rollback: async () => { rolledBack = true; }, release: () => { released = true; } };
  await assert.rejects(changeToFree({ getConnection: async () => c }, 7, 4), e => e.status === 403);
  assert.equal(rolledBack, true); assert.equal(released, true);
});
