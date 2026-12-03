const test = require("node:test");
const assert = require("node:assert/strict");
const { assertPaidFamilyWrite } = require("../src/billing/access");
test("expired paid access preserves self care but blocks paid family changes", async () => {
  process.env.BILLING_INDIA_ENABLED = "true";
  const pool = {
    query: async () => [[{ MonthlyPrice: 799, PlanEndDate: "2020-01-01" }]],
  };
  await assertPaidFamilyWrite(pool, { UserID: 1, RoleCode: "PTA" }, 1);
  await assert.rejects(
    assertPaidFamilyWrite(pool, { UserID: 1, RoleCode: "PTA" }, 2),
    (e) => e.status === 402
  );
  await assertPaidFamilyWrite(
    { query: async () => [[{ MonthlyPrice: 0, PlanEndDate: "2020-01-01" }]] },
    { UserID: 1, RoleCode: "PTA" },
    2
  );
});
