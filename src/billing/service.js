const crypto = require("node:crypto");
const d = require("./domain");
const pricing = require("./pricing");
const { parse } = require("./repository");
const createBillingService = ({
  repository: r,
  google,
  plans,
  fetcher = (...args) => fetch(...args),
  env = process.env,
  otpService,
}) => {
  const assertEnabled = () => {
    if (!d.enabled())
      d.fail(
        "India billing is not available yet. Your existing access is unchanged.",
        503
      );
  };
  const razorpay = async (path, method = "GET", body) => {
    if (!env.RAZORPAY_KEY_ID || !env.RAZORPAY_KEY_SECRET)
      d.fail("Payment provider is not configured", 503);
    const response = await fetcher(`https://api.razorpay.com/v1/${path}`, {
      method,
      headers: {
        Authorization: `Basic ${Buffer.from(
          `${env.RAZORPAY_KEY_ID}:${env.RAZORPAY_KEY_SECRET}`
        ).toString("base64")}`,
        "Content-Type": "application/json",
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(20000),
    });
    if (!response.ok)
      d.fail("Payment provider is temporarily unavailable", 502);
    return response.json();
  };
  const authorize = async (id, secret) => {
    const i = await r.getIntent(id);
    if (!i || !secret || d.hash(secret) !== i.SecretHash)
      d.fail("Payment session was not found", 404);
    return i;
  };
  const createIntent = async (payload, userId) => {
    assertEnabled();
    const plan = await plans.getActivePlanById(Number(payload.planId));
    if (!plan || Number(plan.MonthlyPrice) <= 0)
      d.fail("Select an available paid plan");
    const quote = pricing.quote(plan.MonthlyPrice);
    const amount = quote.totalPaise;
    if (!Number.isSafeInteger(amount) || amount <= 0 || amount > 2147483647)
      d.fail("Invalid configured plan price", 503);
    const product = d.productFor(plan);
    let signup, accountId, groupId, account, initialExternalId, billingAddress;
    if (userId) {
      account = await r.getAccount(userId);
      if (!account || account.CountryCode !== "IN")
        d.fail("An Indian billing address is required");
      if (account.RoleCode === "CT")
        d.fail("Caretaker accounts cannot change plans in the app.", 403);
      if (account.RoleCode !== (plan.PlanCode === "CT_PRO" ? "CT" : "PTA"))
        d.fail(
          "Only the appropriate ELDARA account owner can purchase or renew this plan",
          403
        );
      d.assertRenewalAllowed(account);
      if(require('./planChanges').enabled()){
        const preserved=await require('./planChanges').resumablePaidAccess({query:(...args)=>r.query(...args)},userId);
        if(preserved?.planId===Number(plan.PlanID))d.fail('You already have remaining paid time for this plan. Resume it from Change Plan without paying again.',409);
      }
      billingAddress = account;
      groupId = account.MemberGroupID;
      accountId = account.AccountID || d.hash(`eldara-group:${groupId}`);
      const previous = await r.latest(groupId);
      if (
        previous?.Provider === "RAZORPAY" &&
        new Date(account.PlanEndDate) > new Date() &&
        Number(previous.PlanID) === Number(plan.PlanID)
      )
        initialExternalId = previous.InitialExternalID || previous.PurchaseID;
    } else {
      const p = payload.signup || {};
      require('../privacy/domain').assertAdultDOB(p.dob);
      const legalAcceptance = require('../privacy/domain').consent(p.consent);
      d.verifyContact(payload.emailProof, "EMAIL", p.emailId);
      d.verifyContact(payload.mobileProof, "MOBILE", p.mobileNumber);
      if (
        !String(p.firstName || "").trim() ||
        !String(p.lastName || "").trim() ||
        !/^\d{10}$/.test(d.mobile(p.mobileNumber)) ||
        !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(d.email(p.emailId))
      )
        d.fail("Complete your registration details");
      signup = {
        ...(legalAcceptance ? { legalAcceptance } : {}),
        firstName: String(p.firstName).trim().slice(0, 100),
        lastName: String(p.lastName).trim().slice(0, 100),
        mobileNumber: d.mobile(p.mobileNumber),
        emailId: d.email(p.emailId),
        genderId: p.genderId || null,
        dob: p.dob || null,
        countryId: Number(p.countryId),
        provinceId: Number(p.provinceId),
        districtId: Number(p.districtId),
        cityId: Number(p.cityId),
        areaId: Number(p.areaId),
      };
      if (
        signup.dob &&
        (!/^\d{4}-\d{2}-\d{2}$/.test(signup.dob) ||
          !Number.isFinite(new Date(signup.dob).getTime()) ||
          new Date(signup.dob) > new Date())
      )
        d.fail("Enter a valid date of birth");
      const geo = await r.geoForSignup(signup);
      billingAddress = geo;
      if (!geo || geo.CountryCode !== "IN")
        d.fail("An Indian billing address is required");
      if (
        await r.one(
          "SELECT UserID FROM UserMaster WHERE MobileNumber=? OR EmailID=?",
          [signup.mobileNumber, signup.emailId]
        )
      )
        d.fail("This account already exists. Please sign in.");
      accountId = crypto
        .createHmac("sha256", env.BILLING_CONTACT_SECRET)
        .update(`${signup.emailId}:${signup.mobileNumber}`)
        .digest("hex");
    }
    pricing.assertQuote(payload, quote);
    const priceSnapshot = pricing.snapshot(quote, billingAddress, env);
    pricing.assertInvoiceReady(priceSnapshot);
    d.validateCatalog(await google.catalog(product.productId), {
      BasePlanID: product.basePlanId,
      AmountPaise: amount,
    });
    const id = crypto.randomUUID(),
      secret = crypto.randomBytes(32).toString("base64url");
    const i = await r.createIntent({
      id,
      secret,
      accountId,
      userId,
      groupId,
      plan,
      product,
      signup,
      initialExternalId,
      amount,
      pricing: priceSnapshot,
    });
    return {
      intentId: id,
      secret,
      accountId,
      productId: i.ProductID,
      basePlanId: i.BasePlanID,
      amountPaise: i.AmountPaise,
      pricing: priceSnapshot,
      currency: "INR",
      initialExternalId: i.InitialExternalID,
      lockedProvider: initialExternalId ? "RAZORPAY" : null,
    };
  };
  const startRazorpay = async (id, secret, token) =>
    r.withLock(id, async () => {
      assertEnabled();
      let i = await authorize(id, secret);
      if (i.State === "APPLIED") return { completed: true };
      if (i.UserID) {
        const account = await r.getAccount(i.UserID);
        if (!account) d.fail('Account plan could not be confirmed. Please sign in again.', 403);
        d.assertRenewalAllowed(account);
      }
      if (new Date(i.ExpiresAt) < new Date())
        d.fail(
          "This payment session expired. Restore completed payments before trying again."
        );
      if (!i.InitialExternalID && (!token || String(token).length > 10000))
        d.fail("Select Razorpay on the Google Play payment choice screen");
      if (!i.ProviderOrderID) {
        // Razorpay receipt is deterministic; never use customer data in provider identifiers.
        const existing = await razorpay(
          `orders?receipt=${encodeURIComponent(i.IntentID)}&count=100`
        );
        const order =
          existing.items?.find((order) => order.receipt === i.IntentID) ||
          (await razorpay("orders", "POST", {
            amount: i.AmountPaise,
            currency: "INR",
            receipt: i.IntentID,
            notes: { billingIntent: i.IntentID },
          }));
        if (
          Number(order.amount) !== Number(i.AmountPaise) ||
          order.currency !== "INR"
        )
          d.fail("Payment order does not match this plan", 409);
        i = await r.attachRazorpay(i.IntentID, order.id, token);
      }
      return {
        keyId: env.RAZORPAY_KEY_ID,
        orderId: i.ProviderOrderID,
        amount: i.AmountPaise,
        currency: "INR",
      };
    });
  const applyRazorpay = async (i, payment) => {
    if (
      payment.order_id !== i.ProviderOrderID ||
      payment.status !== "captured" ||
      Number(payment.amount) !== Number(i.AmountPaise) ||
      payment.currency !== "INR"
    )
      d.fail("Payment is still pending or does not match this plan", 409);
    const account = i.UserID
      ? await r.getAccount(i.UserID)
      : await r.geoForSignup(parse(i.SignupJSON));
    const paidAt = new Date(payment.created_at * 1000),
      externalId = i.IntentID;
    const body = {
      originalPreTaxAmount: {
        priceMicros: pricing.micros(pricing.amounts(i).basePaise).priceMicros,
        currency: "INR",
      },
      originalTaxAmount: pricing.micros(pricing.amounts(i).taxPaise),
      transactionTime: paidAt.toISOString(),
      recurringTransaction: {
        ...(i.InitialExternalID
          ? { initialExternalTransactionId: i.InitialExternalID }
          : { externalTransactionToken: i.ExternalToken }),
        externalSubscription: { subscriptionType: "PREPAID" },
      },
      userTaxAddress: {
        regionCode: "IN",
        administrativeArea: String(pricing.amounts(i).placeOfSupply || account.ProvinceName).toUpperCase(),
      },
    };
    return r.apply(i.IntentID, {
      provider: "RAZORPAY",
      token: payment.id,
      orderId: payment.order_id,
      paidAt,
      externalBody: body,
      initialExternalId: i.InitialExternalID || externalId,
    });
  };
  const completeRazorpay = async (id, secret, paymentId) => {
    const i = await authorize(id, secret);
    const previous = await r.applied(id);
    if (previous) return previous;
    if (!i.ProviderOrderID) d.fail("Payment has not started");
    const p = await razorpay(
      `payments/${encodeURIComponent(String(paymentId))}`
    );
    return applyRazorpay(i, p);
  };
  const applyPlay = async (i, token) => {
    const id = i.IntentID;
    if (!token || token.length > 10000) d.fail("Invalid purchase token");
    const previous = await r.applied(id);
    if (previous) return previous;
    const purchase = await google.purchase(token),
      item = d.validatePlay(purchase, i);
    // The original quote is immutable. A later catalog price change must not
    // prevent recovery of a payment already completed at the earlier price.
    const orderId = item.latestSuccessfulOrderId || purchase.latestOrderId;
    const order = await google.order(orderId);
    if (order.purchaseToken !== token || !["PROCESSED"].includes(order.state))
      d.fail("The Google Play order has not completed", 409);
    const amount = order.total;
    const amountPaise =
      Number(amount?.units || 0) * 100 +
      Math.round(Number(amount?.nanos || 0) / 1e7);
    if (
      amount?.currencyCode !== "INR" ||
      !Number.isSafeInteger(amountPaise) ||
      amountPaise < 0 ||
      amountPaise > Number(i.AmountPaise)
    )
      d.fail("Google Play price does not match the configured plan price");
    const paidAt = new Date(
      order.orderHistory?.processedEvent?.eventTime || order.createTime
    );
    if (!Number.isFinite(paidAt.getTime())) d.fail("Invalid payment date");
    const result = await r.apply(id, {
      provider: "PLAY",
      token,
      orderId,
      paidAt,
      playExpiry: new Date(item.expiryTime),
      amountPaise,
    });
    // An acknowledgement retry is durable; never ask the user to pay again.
    try {
      if (
        purchase.acknowledgementState !== "ACKNOWLEDGEMENT_STATE_ACKNOWLEDGED"
      )
        await google.acknowledge(i.ProductID, token);
      await r.query(
        "UPDATE BillingPurchase SET AcknowledgedAt=UTC_TIMESTAMP(3) WHERE IntentID=?",
        [id]
      );
    } catch {
      require('../utils/logger.util').error("Billing acknowledgement pending", id);
    }
    return result;
  };
  const completePlay = async (id, secret, token) =>
    applyPlay(await authorize(id, secret), token);
  const recoverPlay = async (token) => {
    const purchase = await google.purchase(token);
    const accountId =
      purchase.externalAccountIdentifiers?.obfuscatedExternalAccountId;
    const profileId =
      purchase.externalAccountIdentifiers?.obfuscatedExternalProfileId;
    if (!accountId) d.fail("Purchase account was not found");
    const item = purchase.lineItems?.[0];
    const existing = await r.purchaseByToken(token);
    if (existing) return existing;
    const i = await r.one(
      "SELECT * FROM BillingIntent WHERE AccountID=? AND ProductID=? AND State='CREATED' ORDER BY (IntentID=?) DESC,CreatedAt DESC LIMIT 1",
      [accountId, item?.productId || "", profileId || ""]
    );
    if (!i) d.fail("Purchase recovery requires support", 409);
    return applyPlay(i, token);
  };
  const recover = async (id, secret, purchaseToken) => {
    const i = await authorize(id, secret),
      p = await r.applied(id);
    if (p) return { completed: true, ...p };
    if (i.State === "CANCELLED") return { completed: false, cancelled: true };
    if (purchaseToken) {
      const remote = await google.purchase(purchaseToken);
      if (
        remote.externalAccountIdentifiers?.obfuscatedExternalAccountId !==
        i.AccountID ||
        (remote.externalAccountIdentifiers?.obfuscatedExternalProfileId &&
          remote.externalAccountIdentifiers.obfuscatedExternalProfileId !== i.IntentID)
      )
        d.fail("Purchase belongs to another account", 403);
      if (
        remote.subscriptionState ===
        "SUBSCRIPTION_STATE_PENDING_PURCHASE_CANCELED"
      ) {
        await r.query(
          "UPDATE BillingIntent SET State='CANCELLED',SignupJSON=NULL WHERE IntentID=? AND State='CREATED'",
          [id]
        );
        return { completed: false, cancelled: true };
      }
      if (remote.subscriptionState === "SUBSCRIPTION_STATE_PENDING")
        return { completed: false, state: "PENDING", retryable: false };
      return { completed: true, ...(await applyPlay(i, purchaseToken)) };
    }
    if (i.ProviderOrderID) {
      const payments = await razorpay(
        `orders/${encodeURIComponent(i.ProviderOrderID)}/payments`
      );
      const payment = payments.items?.find((x) => x.status === "captured");
      if (payment)
        return { completed: true, ...(await applyRazorpay(i, payment)) };
      // Reuse this order only after the provider confirms there is no payment
      // awaiting capture. A lost checkout callback is never proof of failure.
      const retryable = Array.isArray(payments.items) &&
        payments.items.every((x) => x.status === "failed");
      return { completed: false, state: retryable ? "RETRYABLE" : "PENDING", retryable };
    }
    return { completed: false, state: i.State, retryable: i.State === "CREATED" };
  };
  const registrationContact = async (id, secret, mobileNumber, emailId) => {
    const i = await authorize(id, secret);
    const signup = parse(i.SignupJSON);
    let mobileNumberOnRecord = signup?.mobileNumber ||
      (i.State === "APPLIED" && i.UserID ? (await r.getAccount(i.UserID))?.MobileNumber : null);
    // Cancellation deliberately erases SignupJSON. The existing obfuscated
    // account ID can still bind the original contacts without retaining them.
    if (!mobileNumberOnRecord && i.State === "CANCELLED" && emailId) {
      const expected = crypto.createHmac("sha256", env.BILLING_CONTACT_SECRET)
        .update(`${d.email(emailId)}:${d.mobile(mobileNumber)}`).digest("hex");
      if (expected === i.AccountID) mobileNumberOnRecord = mobileNumber;
    }
    if (!mobileNumberOnRecord)
      d.fail("This registration payment needs support. Please do not pay again.", 409);
    if (!/^\d{10}$/.test(String(mobileNumber || "")) ||
        d.mobile(mobileNumber) !== d.mobile(mobileNumberOnRecord))
      d.fail("Enter the mobile number used for the unfinished registration.", 403);
    return d.mobile(mobileNumberOnRecord);
  };
  const sendRegistrationRecoveryOtp = async (id, secret, mobileNumber, emailId) => {
    const mobile = await registrationContact(id, secret, mobileNumber, emailId);
    await (otpService || require("../services/otp.service")).generateOtp({
      contactType: "MOBILE", contactValue: `+91${mobile}`, validateUnique: false,
    });
    return { sent: true };
  };
  const verifyRegistrationRecoveryOtp = async (id, secret, mobileNumber, otp, emailId) => {
    const mobile = await registrationContact(id, secret, mobileNumber, emailId);
    const verified = await (otpService || require("../services/otp.service")).verifyOtp({
      contactType: "MOBILE", contactValue: `+91${mobile}`, otp,
    });
    if (Number(verified?.IsValid) !== 1) d.fail("The OTP is invalid or expired.", 400);
    // Recovery remains available if new checkout has temporarily been disabled.
    return { mobileProof: d.contactProof("MOBILE", mobile) };
  };
  const recoverRegistration = async (id, secret, mobileNumber, mobileProof, purchaseToken, emailId) => {
    const mobile = await registrationContact(id, secret, mobileNumber, emailId);
    try { d.verifyContact(mobileProof, "MOBILE", mobile); }
    catch { d.fail("Mobile verification expired or invalid. Verify your mobile number again.", 403); }
    const result = await recover(id, secret, purchaseToken);
    // No customer or account details are exposed by this pre-login route.
    return result.completed
      ? { completed: true, PurchaseID: result.PurchaseID }
      : result;
  };
  const restoreForUser = async (token, userId) => {
    const account = await r.getAccount(userId);
    if (!account) d.fail("Account not found", 404);
    const purchase = await google.purchase(token);
    if (
      purchase.externalAccountIdentifiers?.obfuscatedExternalAccountId !==
      (account.AccountID || d.hash(`eldara-group:${account.MemberGroupID}`))
    )
      d.fail("This purchase belongs to another ELDARA account", 403);
    return recoverPlay(token);
  };
  return {
    createIntent,
    startRazorpay,
    completeRazorpay,
    completePlay,
    recover,
    sendRegistrationRecoveryOtp,
    verifyRegistrationRecoveryOtp,
    recoverRegistration,
    recoverPlay,
    restoreForUser,
    applyPlay,
    applyRazorpay,
    razorpay,
    authorize,
  };
};
module.exports = { createBillingService };
