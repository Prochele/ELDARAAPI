const planRepository = require('../repositories/plan.repository');
const { quote } = require('../billing/pricing');

const listActivePlans = async () => {
  const plans = await planRepository.listActivePlans();

  return plans.map((plan) => {
    const pricing = quote(plan.MonthlyPrice);
    return {
      ...plan,
      BaseMonthlyPrice: Number(plan.MonthlyPrice),
      MonthlyPrice: pricing.totalPaise / 100,
      Pricing: pricing,
      YearlyPrice: Number(plan.YearlyPrice),
    };
  });
};

module.exports = {
  listActivePlans,
};
