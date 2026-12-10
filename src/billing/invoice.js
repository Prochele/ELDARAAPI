// One consecutive fiscal-year series shared by both payment paths. Allocation
// is transactional and the payment key makes worker/callback retries idempotent.
const issueInvoiceNumber = async (pool, paymentKey, paidAt) => {
  const date = new Date(paidAt);
  if (!Number.isFinite(date.getTime())) throw new Error("Invalid invoice date");
  const local = new Date(date.getTime() + 330 * 60000);
  const year = local.getUTCFullYear() - (local.getUTCMonth() < 3 ? 1 : 0);
  const fy = `${String(year).slice(-2)}${String(year + 1).slice(-2)}`;
  const c = await pool.getConnection();
  try {
    await c.beginTransaction();
    await c.query(
      "INSERT INTO BillingInvoiceSequence (FiscalYear,NextNumber) VALUES (?,1) ON DUPLICATE KEY UPDATE NextNumber=NextNumber",
      [fy]
    );
    const [[counter]] = await c.query(
      "SELECT NextNumber FROM BillingInvoiceSequence WHERE FiscalYear=? FOR UPDATE",
      [fy]
    );
    const [[existing]] = await c.query(
      "SELECT InvoiceNumber FROM BillingTaxInvoice WHERE PaymentKey=?",
      [paymentKey]
    );
    if (existing) {
      await c.commit();
      return existing.InvoiceNumber;
    }
    if (counter.NextNumber > 999999999)
      throw new Error("Invoice series exhausted");
    const number = `E${fy}-${String(counter.NextNumber).padStart(9, "0")}`;
    await c.query(
      "INSERT INTO BillingTaxInvoice (PaymentKey,InvoiceNumber) VALUES (?,?)",
      [paymentKey, number]
    );
    await c.query(
      "UPDATE BillingInvoiceSequence SET NextNumber=NextNumber+1 WHERE FiscalYear=?",
      [fy]
    );
    await c.commit();
    return number;
  } catch (e) {
    await c.rollback();
    throw e;
  } finally {
    c.release();
  }
};
module.exports = { issueInvoiceNumber };
