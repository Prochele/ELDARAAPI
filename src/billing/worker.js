const { enabled } = require("./domain");
const { parse } = require("./repository");
const pricing = require("./pricing");
const createBillingWorker = ({
  repository: r,
  google,
  service,
  sendReminder,
  sendInvoice,
}) => {
  let busy = false;
  const report = async (p) => {
    try {
      if (p.ReportState === "PENDING") {
        try {
          await google.report(p.IntentID, parse(p.ExternalBody));
        } catch (e) {
          if (e.remoteStatus !== 409) throw e;
          const existing = await google.reported(p.IntentID);
          const expected = pricing.amounts(p);
          if (
            existing.originalPreTaxAmount?.priceMicros !== pricing.micros(expected.basePaise).priceMicros ||
            String(existing.originalTaxAmount?.priceMicros || '0') !== pricing.micros(expected.taxPaise).priceMicros
          )
            throw new Error("Reporting conflict");
        }
        await r.query(
          "UPDATE BillingPurchase SET ReportState='SENT',ReportAttempts=0 WHERE PurchaseID=?",
          [p.PurchaseID]
        );
      }
      if (p.RefundAmountPaise > Number(p.ReportedRefundPaise || 0)) {
        const original = pricing.amounts(p);
        const refunded = pricing.allocate(original, Number(p.RefundAmountPaise));
        const previouslyRefunded = pricing.allocate(original, Number(p.ReportedRefundPaise || 0));
        try {
          await google.refund(p.IntentID, {
            refundTime: new Date(p.RefundedAt || new Date()).toISOString(),
            ...(p.RefundAmountPaise >= p.AmountPaise
              ? { fullRefund: {} }
              : {
                  partialRefund: {
                    refundId: `refund-${p.RefundAmountPaise}`,
                    refundPreTaxAmount: pricing.micros(refunded.basePaise - previouslyRefunded.basePaise),
                    refundTaxAmount: pricing.micros(refunded.taxPaise - previouslyRefunded.taxPaise),
                  },
                }),
          });
        } catch (e) {
          const reported = await google.reported(p.IntentID);
          if (
            Number(reported.currentPreTaxAmount?.priceMicros) !== (original.basePaise - refunded.basePaise) * 10000 ||
            Number(reported.currentTaxAmount?.priceMicros || 0) !== (original.taxPaise - refunded.taxPaise) * 10000
          )
            throw e;
        }
        await r.query(
          "UPDATE BillingPurchase SET ReportState=?,ReportedRefundPaise=GREATEST(ReportedRefundPaise,?) WHERE PurchaseID=?",
          [
            p.RefundAmountPaise >= p.AmountPaise ? "REFUNDED" : "SENT",
            p.RefundAmountPaise,
            p.PurchaseID,
          ]
        );
      }
    } catch {
      await r.query(
        "UPDATE BillingPurchase SET ReportAttempts=ReportAttempts+1,ReportAfter=DATE_ADD(UTC_TIMESTAMP(3),INTERVAL 5 MINUTE) WHERE PurchaseID=?",
        [p.PurchaseID]
      );
      require('../utils/logger.util').error("Billing report retry required", p.PurchaseID);
    }
  };
  const reminders = async () => {
    const [rows] =
      await r.query(`SELECT M.MemberGroupID,M.PlanEndDate,P.PlanName,U.EmailID,U.FirstName FROM MemberGroupMaster M JOIN PlanMaster P ON P.PlanID=M.PlanID
      JOIN UserMaster U ON U.MemberGroupID=M.MemberGroupID AND U.StatusID=1 JOIN UserRoleMapping R ON R.UserID=U.UserID AND R.RoleID=2 AND R.IsActive=1
      WHERE P.MonthlyPrice>0 AND M.IsActive=1 AND M.PlanEndDate>UTC_TIMESTAMP() AND M.PlanEndDate<=DATE_ADD(UTC_TIMESTAMP(),INTERVAL 3 DAY)
      AND NOT EXISTS(SELECT 1 FROM BillingRenewalEmail E WHERE E.MemberGroupID=M.MemberGroupID AND E.ExpiryDate=M.PlanEndDate AND E.State IN ('SENT','SENDING','UNKNOWN'))
      ORDER BY U.UserID LIMIT 100`);
    for (const row of rows) {
      await r.query(
        "INSERT IGNORE INTO BillingRenewalEmail(MemberGroupID,ExpiryDate,State) VALUES (?,?,'READY')",
        [row.MemberGroupID, row.PlanEndDate]
      );
      const [claim] = await r.query(
        "UPDATE BillingRenewalEmail SET State='SENDING',ClaimedAt=UTC_TIMESTAMP(3),Attempts=Attempts+1 WHERE MemberGroupID=? AND ExpiryDate=? AND State='READY'",
        [row.MemberGroupID, row.PlanEndDate]
      );
      if (!claim.affectedRows) continue;
      // Recheck after claiming so renewal cannot leave a stale email queued.
      const current = await r.one(
        "SELECT PlanEndDate FROM MemberGroupMaster WHERE MemberGroupID=?",
        [row.MemberGroupID]
      );
      if (
        new Date(current.PlanEndDate).getTime() !==
        new Date(row.PlanEndDate).getTime()
      )
        continue;
      try {
        const result = await sendReminder(row);
        await r.query(
          "UPDATE BillingRenewalEmail SET State='SENT',SentAt=UTC_TIMESTAMP(3),MessageID=? WHERE MemberGroupID=? AND ExpiryDate=?",
          [result.MessageId || null, row.MemberGroupID, row.PlanEndDate]
        );
      } catch {
        await r.query(
          "UPDATE BillingRenewalEmail SET State='UNKNOWN' WHERE MemberGroupID=? AND ExpiryDate=?",
          [row.MemberGroupID, row.PlanEndDate]
        );
        require('../utils/logger.util').error("Renewal email delivery needs review", row.MemberGroupID);
      }
    }
    // Ambiguous SES delivery is not blindly retried: prevent duplicate reminders.
    await r.query(
      "UPDATE BillingRenewalEmail SET State='UNKNOWN' WHERE State='SENDING' AND ClaimedAt<DATE_SUB(UTC_TIMESTAMP(),INTERVAL 15 MINUTE)"
    );
  };
  const syncPurchase = async (p) => {
    if (p.Provider === "PLAY") {
      const order = await google.order(p.ProviderOrderID);
      if (order.state === "REFUNDED") {
        await r.revoke(p);
        return;
      }
      const purchase = await google.purchase(p.ReceiptToken);
      if (!p.AcknowledgedAt) {
        await google.acknowledge(p.ProductID, p.ReceiptToken);
        await r.query(
          "UPDATE BillingPurchase SET AcknowledgedAt=UTC_TIMESTAMP(3) WHERE PurchaseID=?",
          [p.PurchaseID]
        );
      }
      if (
        purchase.subscriptionState ===
        "SUBSCRIPTION_STATE_PENDING_PURCHASE_CANCELED"
      )
        await r.revoke(p);
    } else {
      const payment = await service.razorpay(
        `payments/${encodeURIComponent(p.ReceiptToken)}`
      );
      const refunded = Number(payment.amount_refunded || 0);
      if (refunded > Number(p.RefundAmountPaise))
        await r.query(
          "UPDATE BillingPurchase SET RefundAmountPaise=?,RefundedAt=UTC_TIMESTAMP(3),ReportState=IF(ReportState='SENT','REFUND_PENDING',ReportState),ReportAfter=UTC_TIMESTAMP(3) WHERE PurchaseID=?",
          [refunded, p.PurchaseID]
        );
      if (refunded >= p.AmountPaise) await r.revoke(p);
    }
    await r.query(
      "UPDATE BillingPurchase SET LastCheckedAt=UTC_TIMESTAMP(3) WHERE PurchaseID=?",
      [p.PurchaseID]
    );
  };
  const invoices = async () => {
    if (!sendInvoice) return;
    const [rows] = await r.query(
      `SELECT P.*,U.EmailID,U.FirstName,U.LastName,U.MobileNumber,M.PlanName FROM BillingPurchase P JOIN UserMaster U ON U.UserID=P.UserID JOIN PlanMaster M ON M.PlanID=P.PlanID WHERE P.Provider='RAZORPAY' AND P.State='APPLIED' AND P.InvoiceState='READY' ORDER BY P.PaidAt LIMIT 50`
    );
    for (const p of rows) {
      const [claim] = await r.query(
        "UPDATE BillingPurchase SET InvoiceState='SENDING',InvoiceClaimedAt=UTC_TIMESTAMP(3) WHERE PurchaseID=? AND InvoiceState='READY'",
        [p.PurchaseID]
      );
      if (!claim.affectedRows) continue;
      try {
        const priceSnapshot = pricing.validate(p.PricingJSON, p.AmountPaise);
        const invoiceNumber = priceSnapshot ? await r.issueInvoiceNumber(`billing:${p.PurchaseID}`, p.PaidAt) : `INV-${p.PurchaseID}`;
        await sendInvoice({
          pricing: priceSnapshot,
          toEmail: p.EmailID,
          firstName: p.FirstName,
          lastName: p.LastName,
          mobileNumber: p.MobileNumber,
          planName: `ELDARA ${p.PlanName} — one month, manual renewal`,
          invoiceNumber,
          paymentTransactionId: p.PurchaseID,
          amountPaise: p.AmountPaise,
          currency: "INR",
          orderId: p.ProviderOrderID,
          paymentId: p.ReceiptToken,
          paymentDate: p.PaidAt,
        });
        await r.query(
          "UPDATE BillingPurchase SET InvoiceState='SENT' WHERE PurchaseID=?",
          [p.PurchaseID]
        );
      } catch {
        await r.query(
          "UPDATE BillingPurchase SET InvoiceState='UNKNOWN' WHERE PurchaseID=?",
          [p.PurchaseID]
        );
        require('../utils/logger.util').error("Billing invoice delivery needs review", p.PurchaseID);
      }
    }
    await r.query(
      "UPDATE BillingPurchase SET InvoiceState='UNKNOWN' WHERE InvoiceState='SENDING' AND InvoiceClaimedAt<DATE_SUB(UTC_TIMESTAMP(),INTERVAL 15 MINUTE)"
    );
  };
  const tick = async () => {
    if (busy || !enabled()) return;
    busy = true;
    try {
      const [reports] = await r.query(
        "SELECT * FROM BillingPurchase WHERE ReportState IN ('PENDING','REFUND_PENDING') AND ReportAfter<=UTC_TIMESTAMP(3) ORDER BY PaidAt LIMIT 50"
      );
      for (const p of reports) await report(p);
      const [purchases] = await r.query(
        `SELECT P.*,I.ProductID FROM BillingPurchase P JOIN BillingIntent I ON I.IntentID=P.IntentID WHERE P.State='APPLIED' AND (P.LastCheckedAt IS NULL OR P.LastCheckedAt<DATE_SUB(UTC_TIMESTAMP(),INTERVAL 6 HOUR)) ORDER BY P.LastCheckedAt LIMIT 50`
      );
      for (const p of purchases)
        try {
          await syncPurchase(p);
        } catch {
          require('../utils/logger.util').error("Billing reconciliation pending", p.PurchaseID);
        }
      const [pending] = await r.query(
        "SELECT * FROM BillingIntent WHERE State='CREATED' AND ProviderOrderID IS NOT NULL AND CreatedAt>DATE_SUB(UTC_TIMESTAMP(),INTERVAL 7 DAY) ORDER BY CreatedAt LIMIT 30"
      );
      for (const i of pending)
        try {
          const payments = await service.razorpay(
            `orders/${encodeURIComponent(i.ProviderOrderID)}/payments`
          );
          const p = payments.items?.find((x) => x.status === "captured");
          if (p) await service.applyRazorpay(i, p);
        } catch {
          require('../utils/logger.util').error("Pending payment reconciliation", i.IntentID);
        }
      try {
        if (process.env.PLAY_RTDN_SUBSCRIPTION) {
          const batch = await google.pull();
          for (const message of batch.receivedMessages || []) {
            try {
              const body = JSON.parse(
                Buffer.from(message.message.data, "base64").toString()
              );
              if (
                body.packageName !==
                (process.env.PLAY_PACKAGE_NAME || "com.eldara")
              )
                throw new Error("Wrong RTDN package");
              const token =
                body.subscriptionNotification?.purchaseToken ||
                body.voidedPurchaseNotification?.purchaseToken;
              if (token) {
                const p = await r.purchaseByToken(token);
                if (p) {
                  if (body.subscriptionNotification?.notificationType === 12)
                    await r.revoke(p);
                  else await syncPurchase(p);
                } else await service.recoverPlay(token);
              }
              await google.ackMessages([message.ackId]);
            } catch {
              require('../utils/logger.util').error("Billing notification pending reconciliation");
            }
          }
        }
      } catch {
        require('../utils/logger.util').error("Billing notification transport unavailable");
      }
      await reminders();
      await invoices();
      // Contact details are retained only until settlement or the recovery window ends.
      await r.query(
        "UPDATE BillingIntent SET SignupJSON=NULL,State='EXPIRED' WHERE State='CREATED' AND ProviderOrderID IS NULL AND CreatedAt<DATE_SUB(UTC_TIMESTAMP(),INTERVAL 7 DAY)"
      );
    } finally {
      busy = false;
    }
  };
  return { tick, report, reminders, syncPurchase, invoices };
};
const startBillingWorker = () => {
  if (!enabled()) return;
  const deps = require("./routes");
  const worker = createBillingWorker({
    ...deps,
    sendReminder: require("../utils/email.util").sendRenewalEmail,
    sendInvoice: require("../utils/email.util").sendPlanInvoiceEmail,
  });
  const run = () =>
    worker
      .tick()
      .catch(() =>
        require('../utils/logger.util').error(
          "Billing worker failed; review configuration and database migration"
        )
      );
  const timer = setInterval(run, 60000);
  timer.unref();
  void run();
  return timer;
};
module.exports = { createBillingWorker, startBillingWorker };
