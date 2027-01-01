const crypto = require("node:crypto");
const fail = (message, status = 400) => {
  const e = new Error(message);
  e.status = status;
  throw e;
};
const enabled = () => process.env.BILLING_INDIA_ENABLED === "true";
const hash = (value) =>
  crypto.createHash("sha256").update(String(value)).digest("hex");
const mobile = (value) =>
  String(value || "")
    .replace(/\D/g, "")
    .replace(/^91(?=\d{10}$)/, "");
const email = (value) =>
  String(value || "")
    .trim()
    .toLowerCase();
// A calendar month, clamped at month end; India has no daylight saving changes.
const addMonth = (value) => {
  const d = new Date(value);
  if (!Number.isFinite(d.getTime())) fail("Invalid payment date");
  const shifted = new Date(d.getTime() + 330 * 60000);
  const day = shifted.getUTCDate();
  shifted.setUTCDate(1);
  shifted.setUTCMonth(shifted.getUTCMonth() + 1);
  const last = new Date(
    Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth() + 1, 0)
  ).getUTCDate();
  shifted.setUTCDate(Math.min(day, last));
  return new Date(shifted.getTime() - 330 * 60000);
};
const renewalEnd = (expiry, paidAt) =>
  addMonth(expiry && new Date(expiry) > new Date(paidAt) ? expiry : paidAt);
// Block new checkout while paid time remains. Receipt verification/recovery
// must stay available so an already-captured payment is never discarded.
const assertRenewalAllowed = (account, now = new Date()) => {
  if (!(Number(account?.MonthlyPrice ?? account?.monthlyPrice) > 0)) return;
  const value = account?.PlanEndDate ?? account?.planEndDate;
  const end = value ? new Date(value) : null;
  if (!end || !Number.isFinite(end.getTime()))
    fail('Your paid expiry date could not be confirmed. Contact info@prochele.com before paying again.', 409);
  if (end > now) {
    const date = end.toLocaleDateString('en-GB', {
      timeZone: 'Asia/Kolkata', day: '2-digit', month: '2-digit', year: 'numeric',
    }).replace(/\//g, '-');
    fail(`Your paid plan is active until ${date}. No payment is needed. You can renew after expiry.`, 409);
  }
};
const products = () => {
  let result;
  try {
    result = JSON.parse(process.env.PLAY_BILLING_PRODUCTS || "{}");
  } catch {
    fail("Billing products are not configured", 503);
  }
  return result;
};
const productFor = (plan) => {
  const p = products()[plan.PlanCode];
  if (!p || !/^[a-z0-9][a-z0-9._]*$/.test(p.productId || "") || !p.basePlanId)
    fail("This paid plan is not available yet", 503);
  return p;
};
const expiredPaid=(price,end,now=new Date())=>Number(price)>0&&(!end||!Number.isFinite(new Date(end).getTime())||new Date(end)<=now);
const planStatus = (profile, now = new Date()) => {
  const paid = Number(profile.monthlyPrice) > 0;
  const expired = expiredPaid(profile.monthlyPrice,profile.planEndDate,now);
  return {
    ...profile,
    paidPlan: paid,
    planExpired: expired,
    effectivePlanCode: expired ? "BASIC" : profile.planCode,
    patronLimit: require("./patronAccess").LIMITS[expired ? "BASIC" : profile.planCode] ?? 0,
    autoRenewal: false,
    serverTime: now.toISOString(),
  };
};
const secret = () => {
  const s = process.env.BILLING_CONTACT_SECRET;
  if (!s || s.length < 32) fail("Billing verification is not configured", 503);
  return s;
};
const contactProof = (type, value, now = Date.now()) => {
  const body = Buffer.from(
    JSON.stringify({
      type,
      value: type === "EMAIL" ? email(value) : mobile(value),
      exp: now + 3600000,
    })
  ).toString("base64url");
  return `${body}.${crypto
    .createHmac("sha256", secret())
    .update(body)
    .digest("base64url")}`;
};
const verifyContact = (proof, type, value, now = Date.now()) => {
  const [body, sig] = String(proof || "").split(".");
  if (!body || !sig) fail("Verify your email and mobile number again");
  const expected = crypto
    .createHmac("sha256", secret())
    .update(body)
    .digest("base64url");
  if (
    sig.length !== expected.length ||
    !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))
  )
    fail("Invalid contact verification");
  let p;
  try {
    p = JSON.parse(Buffer.from(body, "base64url"));
  } catch {
    fail("Invalid contact verification");
  }
  if (
    p.exp <= now ||
    p.type !== type ||
    p.value !== (type === "EMAIL" ? email(value) : mobile(value))
  )
    fail("Contact verification expired or changed");
};
const validateCatalog = (catalog, intent) => {
  const base = catalog.basePlans?.find(
    (p) => p.basePlanId === intent.BasePlanID
  );
  const region = base?.regionalConfigs?.find((p) => p.regionCode === "IN");
  const price = region?.price;
  const paise =
    Number(price?.units || 0) * 100 +
    Math.round(Number(price?.nanos || 0) / 1e7);
  if (
    !base ||
    base.state !== "ACTIVE" ||
    base.prepaidBasePlanType?.billingPeriodDuration !== "P1M" ||
    base.autoRenewingBasePlanType ||
    base.prepaidBasePlanType?.timeExtension === "TIME_EXTENSION_INACTIVE" ||
    region?.newSubscriberAvailability !== true ||
    price?.currencyCode !== "INR" ||
    paise !== Number(intent.AmountPaise)
  ) {
    fail(
      "The Google Play monthly prepaid plan and INR price must match ELDARA before payment can start",
      503
    );
  }
};
const validatePlay = (purchase, intent, now = new Date()) => {
  if (purchase.regionCode !== "IN")
    fail("This payment setup is available for India only");
  const item = purchase.lineItems?.find(
    (i) =>
      i.productId === intent.ProductID &&
      i.offerDetails?.basePlanId === intent.BasePlanID
  );
  if (!item || !item.prepaidPlan || item.autoRenewingPlan)
    fail("A monthly prepaid plan is required");
  if (
    !["SUBSCRIPTION_STATE_ACTIVE", "SUBSCRIPTION_STATE_CANCELED"].includes(
      purchase.subscriptionState
    ) ||
    !Number.isFinite(new Date(item.expiryTime).getTime()) ||
    new Date(item.expiryTime) <= now
  )
    fail("Payment is pending, expired or revoked");
  if (
    purchase.externalAccountIdentifiers?.obfuscatedExternalAccountId !==
    intent.AccountID
  )
    fail("Purchase belongs to another ELDARA account", 403);
  if (!item.latestSuccessfulOrderId && !purchase.latestOrderId)
    fail("Completed order was not found");
  return item;
};
module.exports = {
  fail,
  enabled,
  hash,
  mobile,
  email,
  addMonth,
  renewalEnd,
  assertRenewalAllowed,
  products,
  productFor,
  planStatus,
  expiredPaid,
  contactProof,
  verifyContact,
  validatePlay,
  validateCatalog,
};
