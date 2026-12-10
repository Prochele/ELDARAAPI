const test = require('node:test');
const assert = require('node:assert/strict');

const planRepository = require('../src/repositories/plan.repository');
const planService = require('../src/services/plan.service');

test('listActivePlans returns the tax-inclusive total and the original base price', async () => {
  const original = planRepository.listActivePlans;

  planRepository.listActivePlans = async () => [
    {
      PlanID: 3,
      PlanCode: 'PREMIUM',
      PlanName: 'Premium',
      MonthlyPrice: '799.00',
      YearlyPrice: '5999.00',
    },
  ];

  try {
    const plans = await planService.listActivePlans();

    assert.equal(plans[0].MonthlyPrice, 942.82);
    assert.equal(plans[0].YearlyPrice, 5999);
    assert.equal(plans[0].BaseMonthlyPrice, 799);
    assert.equal(plans[0].Pricing.taxPaise, 14382);
  } finally {
    planRepository.listActivePlans = original;
  }
});
