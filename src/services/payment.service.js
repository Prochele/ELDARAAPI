const crypto = require('crypto');
const pricing = require('../billing/pricing');
const env = require('../config/env');
const emailUtil = require('../utils/email.util');
const paymentRepository = require('../repositories/payment.repository');
const planRepository = require('../repositories/plan.repository');

const getCurrency = () => env.RAZORPAY_CURRENCY || 'INR';

const assertRazorpayConfig = () => {
  if (!env.RAZORPAY_KEY_ID || !env.RAZORPAY_KEY_SECRET) {
    throw new Error('Razorpay test keys are not configured');
  }
};

const createRazorpayOrder = async (payload, userId) => {
  if (process.env.BILLING_LEGACY_CHECKOUT_DISABLED === 'true') {
    throw new Error('Please update ELDARA to use Google Play payment choice.');
  }
  if (userId) {
    const account = await require('../repositories/account.repository').getProfile(userId);
    if (!account) throw new Error('Account plan could not be confirmed. Please sign in again.');
    require('../billing/domain').assertRenewalAllowed(account);
  }
  assertRazorpayConfig();

  const planId = Number(payload.planId);

  if (!Number.isInteger(planId) || planId <= 0) {
    throw new Error('A valid plan is required');
  }

  const plan = await planRepository.getActivePlanById(planId);

  if (!plan) {
    throw new Error('The selected plan is unavailable');
  }

  const quote = pricing.quote(plan.MonthlyPrice);
  pricing.assertQuote(payload, quote);
  const priceSnapshot = pricing.snapshot(quote, await paymentRepository.getBillingAddress(payload, userId));
  pricing.assertInvoiceReady(priceSnapshot);
  const amountPaise = quote.totalPaise;

  if (!Number.isFinite(amountPaise) || amountPaise <= 0) {
    throw new Error('The selected plan does not require payment');
  }

  const currency = getCurrency();
  if (currency !== 'INR') throw new Error('Indian plan payments must use INR.');
  const receipt = `plan_${plan.PlanID}_${Date.now()}`;

  const response = await fetch('https://api.razorpay.com/v1/orders', {
    method: 'POST',
    headers: {
      Authorization: `Basic ${Buffer.from(`${env.RAZORPAY_KEY_ID}:${env.RAZORPAY_KEY_SECRET}`).toString('base64')}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      amount: amountPaise,
      currency,
      receipt,
      notes: {
        planId: String(plan.PlanID),
        planName: plan.PlanName,
        mobileNumber: payload.mobileNumber || '',
        emailId: payload.emailId || '',
      },
    }),
  });

  const order = await response.json();

  if (!response.ok) {
    throw new Error(order?.error?.description || 'Unable to create Razorpay order');
  }

  if (order.amount !== amountPaise || order.currency !== currency || !order.id)
    throw new Error('The payment order does not match the reviewed total. Please contact support before paying.');
  const paymentTransactionId = await paymentRepository.createTransaction({
    pricing: priceSnapshot,
    planId: plan.PlanID,
    orderId: order.id,
    amountPaise,
    currency,
    firstName: payload.firstName,
    lastName: payload.lastName,
    mobileNumber: payload.mobileNumber,
    emailId: payload.emailId,
  });

  return {
    pricing: priceSnapshot,
    keyId: env.RAZORPAY_KEY_ID,
    orderId: order.id,
    amount: amountPaise,
    currency,
    paymentTransactionId,
    planId: plan.PlanID,
    planName: plan.PlanName,
  };
};

const verifyPayment = async (payload) => {
  assertRazorpayConfig();

  const { razorpayOrderId, razorpayPaymentId, razorpaySignature } = payload;

  if (!razorpayOrderId || !razorpayPaymentId || !razorpaySignature) {
    return {
      success: false,
      message: 'Payment verification details are required',
    };
  }

  const expectedSignature = crypto
    .createHmac('sha256', env.RAZORPAY_KEY_SECRET)
    .update(`${razorpayOrderId}|${razorpayPaymentId}`)
    .digest('hex');

  if (expectedSignature !== razorpaySignature) {
    await paymentRepository.markTransactionFailed({
      orderId: razorpayOrderId,
      failureCode: 'SIGNATURE_VERIFICATION_FAILED',
      failureDescription: 'Payment signature verification failed',
      failureSource: 'API_VERIFY',
      providerErrorRaw: JSON.stringify({
        razorpayOrderId,
        razorpayPaymentId,
      }),
    });

    return {
      success: false,
      message: 'Payment signature verification failed',
    };
  }

  const transaction = await paymentRepository.markTransactionVerified({
    orderId: razorpayOrderId,
    paymentId: razorpayPaymentId,
    signature: razorpaySignature,
  });

  if (!transaction) {
    return {
      success: false,
      message: 'Payment transaction was not found or already used',
    };
  }

  try {
    const priceSnapshot = pricing.validate(transaction.PricingJSON, transaction.AmountPaise);
    const invoiceNumber = priceSnapshot ? await require('../billing/invoice').issueInvoiceNumber(
      require('../config/db'), `legacy:${transaction.PaymentTransactionID}`, transaction.VerifiedOn) : `INV-${transaction.PaymentTransactionID}`;
    await emailUtil.sendPlanInvoiceEmail({
      pricing: priceSnapshot,
      toEmail: transaction.EmailID,
      invoiceNumber,
      paymentTransactionId: transaction.PaymentTransactionID,
      firstName: transaction.FirstName,
      lastName: transaction.LastName,
      mobileNumber: transaction.MobileNumber,
      planName: `ELDARA ${transaction.PlanName} Plan`,
      amountPaise: transaction.AmountPaise,
      currency: transaction.Currency,
      orderId: transaction.ProviderOrderID,
      paymentId: transaction.ProviderPaymentID,
      paymentDate: transaction.VerifiedOn,
    });
  } catch (error) {
    require('../utils/logger.util').error('Plan invoice email send failed', require('../utils/logger.util').safeError(error));
  }

  return {
    success: true,
    message: 'Payment verified successfully',
  };
};

const recordPaymentFailure = async (payload) => {
  assertRazorpayConfig();

  if (!payload.razorpayOrderId) {
    return {
      success: false,
      message: 'Razorpay order id is required to record payment failure',
    };
  }

  await paymentRepository.markTransactionFailed({
    orderId: payload.razorpayOrderId,
    failureCode: payload.failureCode,
    failureDescription: payload.failureDescription,
    failureSource: payload.failureSource || 'RAZORPAY_CHECKOUT',
    providerErrorRaw: payload.providerErrorRaw
      ? JSON.stringify(payload.providerErrorRaw)
      : null,
  });

  return {
    success: true,
    message: 'Payment failure recorded successfully',
  };
};

module.exports = {
  createRazorpayOrder,
  recordPaymentFailure,
  verifyPayment,
};
