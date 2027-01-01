// Read-only preflight. It never creates a product, changes a price, sends an
// email, charges a card, or changes database rows.
require("dotenv").config({ quiet: true });
const { createGoogleClient } = require("../src/billing/google");
const d = require("../src/billing/domain");
const pricing = require("../src/billing/pricing");
const run = async () => {
  const required = [
    "BILLING_CONTACT_SECRET",
    "BILLING_SERVICE_SAC",
    "PLAY_BILLING_PRODUCTS",
    "PLAY_SERVICE_ACCOUNT_EMAIL",
    "PLAY_SERVICE_ACCOUNT_PRIVATE_KEY",
    "PLAY_RTDN_SUBSCRIPTION",
  ];
  const missing = required.filter((k) => !process.env[k]);
  if (missing.length)
    throw new Error(`Missing configuration: ${missing.join(", ")}`);
  if (!/^\d{6}$/.test(process.env.BILLING_SERVICE_SAC))
    throw new Error("BILLING_SERVICE_SAC must contain six digits");
  if (process.env.BILLING_CONTACT_SECRET.length < 32)
    throw new Error("BILLING_CONTACT_SECRET must have at least 32 characters");
  if (
    !/^projects\/[^/]+\/subscriptions\/[^/]+$/.test(
      process.env.PLAY_RTDN_SUBSCRIPTION
    )
  )
    throw new Error("Invalid Pub/Sub subscription resource name");
  const pool = require("../src/config/db");
  try {
    const [time] = await pool.query(
      "SELECT @@session.time_zone zone, TIMESTAMPDIFF(SECOND,UTC_TIMESTAMP(),NOW()) utcOffset"
    );
    if (Number(time[0].utcOffset) !== 0)
      throw new Error(
        "The database session must use UTC before billing rollout"
      );
    const [plans] = await pool.query(
      "SELECT PlanID,PlanCode,MonthlyPrice FROM PlanMaster WHERE IsActive=1 AND MonthlyPrice>0"
    );
    const google = createGoogleClient();
    for (const plan of plans) {
      const p = d.productFor(plan);
      d.validateCatalog(await google.catalog(p.productId), {
        BasePlanID: p.basePlanId,
        AmountPaise: pricing.quote(plan.MonthlyPrice).totalPaise,
      });
      console.log(
        `${plan.PlanCode}: monthly prepaid INR price matches Google Play`
      );
    }
    for (const table of [
      "BillingIntent",
      "BillingAccount",
      "BillingPurchase",
      "BillingRenewalEmail",
    ])
      await pool.query(`SELECT 1 FROM ${table} LIMIT 1`);
    await pool.query("SELECT PricingJSON FROM BillingIntent LIMIT 1");
    await pool.query("SELECT PricingJSON FROM BillingPurchase LIMIT 1");
    await pool.query("SELECT NextNumber FROM BillingInvoiceSequence LIMIT 1");
    await pool.query("SELECT InvoiceNumber FROM BillingTaxInvoice LIMIT 1");
    console.log(
      "India billing configuration checks passed. Complete device testing before production activation."
    );
  } finally {
    await pool.end();
  }
};
run().catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});
