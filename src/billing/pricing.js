// Monetary values are integer paise. PlanMaster stores the price BEFORE GST.
const VERSION = "in-gst18-exclusive-v1";
const RATE = 1800;
const billingError = (message, status = 409) => Object.assign(new Error(message), { status });
const merchant = {
  name: "PROCHELE SOFTWARE SOLUTIONS PRIVATE LIMITED",
  gstin: "33AAQCP1913L1Z7",
  registeredFrom: "2026-12-07",
  address:
    "Plot No.264, F22, F Block, Cabin No.C09, Seat No.H11, 2nd Main Road, Anna Nagar East, Chennai, Tamil Nadu 600102",
};
const paise = (value) => {
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(String(value));
  if (!match) throw new Error("Invalid configured plan price");
  const result =
    Number(match[1]) * 100 + Number((match[2] || "").padEnd(2, "0"));
  if (!Number.isSafeInteger(result) || result > 1819901395)
    throw new Error("Invalid configured plan price");
  return result;
};
const quote = (monthlyPrice) => {
  const basePaise = paise(monthlyPrice);
  const taxPaise = Number((BigInt(basePaise) * BigInt(RATE) + 5000n) / 10000n);
  return {
    version: VERSION,
    currency: "INR",
    basePaise,
    taxRateBps: basePaise ? RATE : 0,
    taxPaise,
    totalPaise: basePaise + taxPaise,
  };
};
const assertQuote = (payload, pricing) => {
  // An older client must refresh/update before accepting a new tax-inclusive price.
  if (payload.pricingVersion !== VERSION)
    throw billingError(
      "Please update ELDARA, then review the total including GST before paying."
    );
  if (payload.expectedAmountPaise !== pricing.totalPaise)
    throw billingError(
      "The plan price has changed. Refresh the plans and review the total including GST before paying."
    );
};
const snapshot = (pricing, address, env = process.env) => {
  if (
    address?.CountryCode !== "IN" ||
    !String(address.ProvinceName || "").trim()
  )
    throw billingError(
      "An Indian billing state is required before payment. Please update your address.", 400
    );
  return {
    ...pricing,
    merchant: { ...merchant },
    placeOfSupply: address.ProvinceName.trim(),
    sac: /^\d{6}$/.test(env.BILLING_SERVICE_SAC || "")
      ? env.BILLING_SERVICE_SAC
      : null,
    taxType: /^tamil\s*nadu$/i.test(address.ProvinceName.trim())
      ? "CGST_SGST"
      : "IGST",
  };
};
const assertInvoiceReady = (pricing) => {
  if (!pricing.sac)
    throw billingError(
      "Payments are temporarily unavailable while tax details are being updated. Please try again later.", 503
    );
};
const parse = (value) =>
  typeof value === "string" ? JSON.parse(value) : value;
const validate = (value, total) => {
  const p = parse(value);
  if (!p) return null; // An existing payment predating GST keeps its original treatment.
  if (
    p.version !== VERSION ||
    p.currency !== "INR" ||
    ![p.basePaise, p.taxPaise, p.totalPaise].every(
      (n) => Number.isSafeInteger(n) && n >= 0
    ) ||
    p.basePaise + p.taxPaise !== p.totalPaise ||
    (total !== undefined && p.totalPaise !== Number(total))
  )
    throw new Error(
      "Payment pricing could not be confirmed. Please contact support before paying again."
    );
  return p;
};
// Allocation by cumulative gross amount prevents drift across partial refunds.
const allocate = (pricing, gross) => {
  if (!Number.isSafeInteger(gross) || gross < 0 || gross > pricing.totalPaise)
    throw new Error("Invalid payment allocation");
  const taxPaise = pricing.totalPaise
    ? Number(
        (BigInt(gross) * BigInt(pricing.taxPaise) +
          BigInt(Math.floor(pricing.totalPaise / 2))) /
          BigInt(pricing.totalPaise)
      )
    : 0;
  return { basePaise: gross - taxPaise, taxPaise, totalPaise: gross };
};
const purchasePricing = (value, amount) => {
  const p = validate(value);
  return p ? { ...p, ...allocate(p, Number(amount)) } : null;
};
const amounts = (purchase) => {
  const totalPaise = Number(purchase.AmountPaise);
  return (
    validate(purchase.PricingJSON, totalPaise) || {
      basePaise: totalPaise,
      taxPaise: 0,
      totalPaise,
    }
  );
};
const micros = (amount) => ({
  priceMicros: String(BigInt(amount) * 10000n),
  currency: "INR",
});
module.exports = {
  VERSION,
  quote,
  assertQuote,
  snapshot,
  assertInvoiceReady,
  validate,
  allocate,
  purchasePricing,
  amounts,
  micros,
};
