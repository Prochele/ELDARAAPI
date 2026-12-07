const accountRepository = require('../repositories/account.repository');
const paymentRepository = require('../repositories/payment.repository');
const planRepository = require('../repositories/plan.repository');

const getProfile = async (userId) => {
  const profile = await accountRepository.getProfile(userId);
  if(!profile)return null;
  if(require('../billing/planChanges').enabled())profile.resumablePaidPlan=await require('../billing/planChanges').resumablePaidAccess(require('../config/db'),userId);
  return require('../billing/domain').planStatus(profile);
};

const updateEmail = async (userId, emailId) => {
  return accountRepository.updateEmail(userId, emailId);
};

const updatePhone = async (userId, mobileNumber) => {
  return accountRepository.updatePhone(userId, mobileNumber);
};

const updatePlan = async (userId, planId, paymentTransactionId, confirmation) => {
  const selectedPlanId = Number(planId);

  if (!Number.isInteger(selectedPlanId) || selectedPlanId <= 0) {
    return {
      IsSuccess: 0,
      Message: 'A valid plan is required',
    };
  }

  const account = await accountRepository.getProfile(userId);
  if (account?.roleCode === 'CT') {
    return { IsSuccess: 0, Message: 'Caretaker accounts cannot change plans in the app.' };
  }
  if (!['PTA', 'PTASelf', 'PTAFamily'].includes(account?.roleCode)) {
    return { IsSuccess: 0, Message: 'Only the account owner can change this plan.' };
  }
  const plan = await planRepository.getActivePlanById(selectedPlanId);

  if (!plan) {
    return {
      IsSuccess: 0,
      Message: 'The selected plan is unavailable',
    };
  }

  if (plan.PlanCode === 'CT_PRO') {
    return { IsSuccess: 0, Message: 'Caretaker Pro is not available for a Patron Admin account. Please choose a patron plan.' };
  }

  const requiresPayment = Number(plan.MonthlyPrice) > 0;

  if (requiresPayment && process.env.BILLING_LEGACY_CHECKOUT_DISABLED === 'true') {
    return { IsSuccess: 0, Message: 'Please update ELDARA and use the secure payment flow to renew your plan.' };
  }
  if (requiresPayment) {
    const transaction = await paymentRepository.getVerifiedUnusedTransaction(
      paymentTransactionId
    );

    if (!transaction || Number(transaction.PlanID) !== selectedPlanId) {
      return {
        IsSuccess: 0,
        Message: 'A verified payment is required for this plan',
      };
    }

    const result = await accountRepository.updatePlan(
      userId,
      selectedPlanId,
      transaction.PaymentTransactionID
    );

    if (result?.IsSuccess === 1) {
      await paymentRepository.markTransactionUsed(
        transaction.PaymentTransactionID,
        userId,
        result.MemberGroupID
      );
    }

    return result;
  }

  const changes=require('../billing/planChanges');
  if(changes.enabled()) return changes.changeToFree(require('../config/db'),userId,selectedPlanId,confirmation);
  if(confirmation) return {IsSuccess:0,Message:'Updated plan controls are not enabled yet. Your existing plan is unchanged.'};
  return accountRepository.updatePlan(userId, selectedPlanId, null);
};

const removeAccount = async (userId) => {
  return accountRepository.removeAccount(userId);
};

module.exports = {
  getProfile,
  updateEmail,
  updatePhone,
  updatePlan,
  removeAccount,
};
