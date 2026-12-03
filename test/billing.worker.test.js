const test = require("node:test");
const assert = require("node:assert/strict");
const { createBillingWorker } = require("../src/billing/worker");
test("partial refund reports only the new refund amount using the documented API fields", async () => {
  let body;
  const writes = [];
  const worker = createBillingWorker({
    repository: {
      query: async (...a) => {
        writes.push(a);
        return [];
      },
    },
    google: {
      refund: async (id, b) => {
        body = b;
      },
    },
    service: {},
  });
  await worker.report({
    IntentID: "external-1",
    PurchaseID: "p1",
    ReportState: "REFUND_PENDING",
    AmountPaise: 79900,
    RefundAmountPaise: 20000,
    ReportedRefundPaise: 10000,
    RefundedAt: "2026-12-03T00:00:00Z",
  });
  assert.equal(body.partialRefund.refundPreTaxAmount.priceMicros, "100000000");
  assert.equal(body.partialRefund.refundId, "refund-20000");
  assert.equal(body.refundTime, "2026-12-03T00:00:00.000Z");
  assert.equal(writes[0][1][0], "SENT");
});
test("an ambiguous refund retry is reconciled against the existing Google transaction", async () => {
  let retries = 0;
  const worker = createBillingWorker({
    repository: {
      query: async (sql) => {
        if (sql.includes("ReportAttempts+1")) retries++;
        return [];
      },
    },
    google: {
      refund: async () => {
        throw new Error("duplicate");
      },
      reported: async () => ({
        currentPreTaxAmount: { priceMicros: "599000000" },
      }),
    },
    service: {},
  });
  await worker.report({
    IntentID: "external-1",
    PurchaseID: "p1",
    ReportState: "REFUND_PENDING",
    AmountPaise: 79900,
    RefundAmountPaise: 20000,
    ReportedRefundPaise: 10000,
  });
  assert.equal(retries, 0);
});
test("expired Google prepaid access is not confused with a refund of separately preserved access", async () => {
  let revoked = false;
  const worker = createBillingWorker({
    repository: {
      query: async () => [],
      revoke: async () => {
        revoked = true;
      },
    },
    google: {
      order: async () => ({ state: "PROCESSED" }),
      purchase: async () => ({
        subscriptionState: "SUBSCRIPTION_STATE_EXPIRED",
      }),
      acknowledge: async () => {},
    },
    service: {},
  });
  await worker.syncPurchase({
    Provider: "PLAY",
    ProviderOrderID: "order",
    ReceiptToken: "token",
    AcknowledgedAt: new Date(),
    PurchaseID: "p1",
  });
  assert.equal(revoked, false);
});
