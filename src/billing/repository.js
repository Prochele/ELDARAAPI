const { randomUUID } = require("node:crypto");
const { hash, fail, renewalEnd } = require("./domain");
const parse = (value) =>
  typeof value === "string" ? JSON.parse(value) : value;
const createBillingRepository = (pool) => {
  const scope = new (require("node:async_hooks").AsyncLocalStorage)();
  const query = (...args) => (scope.getStore() || pool).query(...args);
  const one = async (sql, args = [], connection = scope.getStore() || pool) =>
    (await connection.query(sql, args))[0][0];
  const getIntent = (id) =>
    one("SELECT * FROM BillingIntent WHERE IntentID=?", [id]);
  const getAccount = (userId) =>
    one(
      `SELECT U.UserID,U.MemberGroupID,U.FirstName,U.LastName,U.MobileNumber,U.EmailID,
    M.PlanID,M.PlanEndDate,P.MonthlyPrice,C.CountryCode,V.ProvinceName,A.AccountID,
    (SELECT R.RoleCode FROM UserRoleMapping UR JOIN RoleMaster R ON R.RoleID=UR.RoleID WHERE UR.UserID=U.UserID AND UR.IsActive=1 LIMIT 1) RoleCode
    FROM UserMaster U JOIN MemberGroupMaster M ON M.MemberGroupID=U.MemberGroupID
    JOIN PlanMaster P ON P.PlanID=M.PlanID JOIN GeoMappingDetails G ON G.GeoMappingID=U.GeoMappingID
    JOIN CountryMaster C ON C.CountryID=G.CountryID JOIN ProvinceMaster V ON V.ProvinceID=G.ProvinceID
    LEFT JOIN BillingAccount A ON A.MemberGroupID=M.MemberGroupID WHERE U.UserID=? AND U.StatusID=1`,
      [userId]
    );
  const createIntent = async (i) => {
    await query(
      `INSERT INTO BillingIntent (IntentID,SecretHash,AccountID,UserID,MemberGroupID,PlanID,PlanCode,ProductID,BasePlanID,AmountPaise,SignupJSON,InitialExternalID,PricingJSON,CreatedAt,ExpiresAt)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,UTC_TIMESTAMP(3),DATE_ADD(UTC_TIMESTAMP(3),INTERVAL 1 DAY))`,
      [
        i.id,
        hash(i.secret),
        i.accountId,
        i.userId || null,
        i.groupId || null,
        i.plan.PlanID,
        i.plan.PlanCode,
        i.product.productId,
        i.product.basePlanId,
        i.amount,
        i.signup ? JSON.stringify(i.signup) : null,
        i.initialExternalId || null,
        i.pricing ? JSON.stringify(i.pricing) : null,
      ]
    );
    return getIntent(i.id);
  };
  const latest = (groupId) =>
    one(
      `SELECT * FROM BillingPurchase WHERE MemberGroupID=? AND State='APPLIED'
      ${require('./planChanges').enabled() ? `AND NOT EXISTS(SELECT 1 FROM BillingAccessReset R
        JOIN BillingIntent I ON I.IntentID=BillingPurchase.IntentID
        WHERE R.MemberGroupID=BillingPurchase.MemberGroupID AND R.PreservePaidAccess=0 AND I.AppliedAt<=R.ResetAt)` : ''}
      ORDER BY PaidAt DESC,PurchaseID DESC LIMIT 1`,
      [groupId]
    );
  const applied = (id) =>
    one(
      "SELECT PurchaseID,UserID,MemberGroupID,AccessEnd,Provider FROM BillingPurchase WHERE IntentID=?",
      [id]
    );
  const attachRazorpay = async (id, orderId, token) => {
    await query(
      `UPDATE BillingIntent SET Provider='RAZORPAY',ProviderOrderID=?,ExternalToken=? WHERE IntentID=? AND State='CREATED' AND ProviderOrderID IS NULL`,
      [orderId, token || null, id]
    );
    return getIntent(id);
  };
  const geoForSignup = async (p) =>
    one(
      `SELECT G.GeoMappingID,C.CountryCode,V.ProvinceName FROM GeoMappingDetails G JOIN CountryMaster C ON C.CountryID=G.CountryID JOIN ProvinceMaster V ON V.ProvinceID=G.ProvinceID
    WHERE G.CountryID=? AND G.ProvinceID=? AND G.DistrictID=? AND G.CityID=? AND G.AreaID=?`,
      [p.countryId, p.provinceId, p.districtId, p.cityId, p.areaId]
    );
  const applyOnce = async (id, receipt) => {
    const c = await pool.getConnection();
    try {
      await c.beginTransaction();
      const i = await one(
        "SELECT * FROM BillingIntent WHERE IntentID=? FOR UPDATE",
        [id],
        c
      );
      if (!i) fail("Payment session not found", 404);
      const existing = await one(
        "SELECT * FROM BillingPurchase WHERE IntentID=? OR ReceiptHash=?",
        [id, hash(`${receipt.provider}:${receipt.token}`)],
        c
      );
      if (existing) {
        if (existing.IntentID !== id)
          fail("This payment was already applied. Refresh your plan.", 409);
        await c.commit();
        return existing;
      }
      let userId = i.UserID,
        groupId = i.MemberGroupID;
      const p = parse(i.SignupJSON);
      if (p) {
        if (
          await one(
            "SELECT UserID FROM UserMaster WHERE MobileNumber=? OR EmailID=? LIMIT 1",
            [p.mobileNumber, p.emailId],
            c
          )
        )
          fail(
            "An account already exists. Sign in to recover this purchase.",
            409
          );
        const geo = await geoForSignup(p);
        if (!geo || geo.CountryCode !== "IN")
          fail("An Indian billing address is required");
        const [group] = await c.query(
          `INSERT INTO MemberGroupMaster (GroupName,PlanID,PlanStartDate,PlanEndDate,IsPlanActive,AutoRenewal,IsActive,CreatedBy,CreatedDate)
          VALUES (?,?,?, ?,1,0,1,1,UTC_TIMESTAMP())`,
          [
            `${p.firstName} ${p.lastName} Group`.slice(0, 100),
            i.PlanID,
            receipt.paidAt,
            receipt.paidAt,
          ]
        );
        groupId = group.insertId;
        const [u] = await c.query(
          `INSERT INTO UserMaster (FirstName,LastName,MobileNumber,EmailID,GenderID,DOB,StatusID,GeoMappingID,MemberGroupID,CreatedOn) VALUES (?,?,?,?,?,?,1,?,?,UTC_TIMESTAMP())`,
          [
            p.firstName,
            p.lastName,
            p.mobileNumber,
            p.emailId,
            p.genderId || null,
            p.dob || null,
            geo.GeoMappingID,
            groupId,
          ]
        );
        userId = u.insertId;
        if (p.legalAcceptance) await require('../privacy/repository').recordConsent(
          c,userId,p.legalAcceptance,`billing:${id}`
        );
        await c.query(
          "INSERT INTO UserRoleMapping (UserID,RoleID,IsActive,CreatedOn) VALUES (?,?,1,UTC_TIMESTAMP())",
          [userId, i.PlanCode === "CT_PRO" ? 3 : 2]
        );
      }
      const m = await one(
        "SELECT M.*,P.MonthlyPrice FROM MemberGroupMaster M JOIN PlanMaster P ON P.PlanID=M.PlanID WHERE M.MemberGroupID=? FOR UPDATE",
        [groupId],
        c
      );
      if (!m) fail("Account plan not found", 404);
      if (
        Number(m.MonthlyPrice) > 0 &&
        Number(m.PlanID) !== Number(i.PlanID) &&
        new Date(m.PlanEndDate) > new Date()
      )
        fail("Renew your current plan, or change plans after its expiry");
      // Snapshot prior access once; migration never shortens previously granted access.
      await c.query(
        `INSERT IGNORE INTO BillingAccount (MemberGroupID,AccountID,BaselineEndDate,BaselinePlanID) VALUES (?,?,?,?)`,
        [
          groupId,
          i.AccountID,
          Number(m.MonthlyPrice) > 0 && !p ? m.PlanEndDate : null,
          m.PlanID,
        ]
      );
      const start =
        Number(m.MonthlyPrice) > 0 && new Date(m.PlanEndDate) > receipt.paidAt
          ? new Date(m.PlanEndDate)
          : receipt.paidAt;
      const end = renewalEnd(start, receipt.paidAt);
      const purchaseId = randomUUID();
      await c.query(
        `INSERT INTO BillingPurchase (PurchaseID,IntentID,Provider,ReceiptHash,ReceiptToken,ProviderOrderID,MemberGroupID,UserID,PlanID,AmountPaise,PaidAt,AccessStart,AccessEnd,PlayExpiry,InitialExternalID,ExternalBody,PricingJSON,ReportState,ReportAfter)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,UTC_TIMESTAMP(3))`,
        [
          purchaseId,
          id,
          receipt.provider,
          hash(`${receipt.provider}:${receipt.token}`),
          receipt.token,
          receipt.orderId,
          groupId,
          userId,
          i.PlanID,
          receipt.amountPaise ?? i.AmountPaise,
          receipt.paidAt,
          start,
          end,
          receipt.playExpiry || null,
          receipt.initialExternalId || null,
          receipt.externalBody ? JSON.stringify(receipt.externalBody) : null,
          i.PricingJSON ? JSON.stringify(require("./pricing").purchasePricing(i.PricingJSON, receipt.amountPaise ?? i.AmountPaise)) : null,
          receipt.provider === "RAZORPAY" ? "PENDING" : null,
        ]
      );
      if (receipt.provider === "RAZORPAY")
        await c.query(
          "UPDATE BillingPurchase SET InvoiceState='READY' WHERE PurchaseID=?",
          [purchaseId]
        );
      await c.query(
        `UPDATE MemberGroupMaster SET PlanID=?,PlanStartDate=IF(PlanEndDate>?,PlanStartDate,?),PlanEndDate=?,IsPlanActive=1,AutoRenewal=0,UpdatedBy=?,UpdatedDate=UTC_TIMESTAMP() WHERE MemberGroupID=?`,
        [i.PlanID, receipt.paidAt, receipt.paidAt, end, userId, groupId]
      );
      if(require('./planChanges').enabled())await c.query('UPDATE BillingAccessReset SET ResumedAt=COALESCE(ResumedAt,UTC_TIMESTAMP(3)) WHERE MemberGroupID=? AND PreservePaidAccess=1',[groupId]);
      await c.query(
        `UPDATE BillingIntent SET State='APPLIED',UserID=?,MemberGroupID=?,Provider=?,AppliedAt=UTC_TIMESTAMP(3),SignupJSON=NULL WHERE IntentID=?`,
        [userId, groupId, receipt.provider, id]
      );
      await c.commit();
      return applied(id);
    } catch (e) {
      await c.rollback();
      throw e;
    } finally {
      c.release();
    }
  };
  const apply = async (id, receipt) => {
    // A rolled-back transaction never granted access. Retry transient lock races;
    // unique receipt and intent indexes still prevent duplicate grants.
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        return await applyOnce(id, receipt);
      } catch (e) {
        if (e.code !== "ER_LOCK_DEADLOCK" || attempt === 2) throw e;
        await new Promise((resolve) => setTimeout(resolve, 20 * (attempt + 1)));
      }
    }
  };
  const revoke = async (purchase) => {
    const c = await pool.getConnection();
    try {
      await c.beginTransaction();
      await one(
        "SELECT MemberGroupID FROM MemberGroupMaster WHERE MemberGroupID=? FOR UPDATE",
        [purchase.MemberGroupID],
        c
      );
      await c.query(
        "UPDATE BillingPurchase SET State='REFUNDED' WHERE PurchaseID=?",
        [purchase.PurchaseID]
      );
      const base = await one(
        "SELECT * FROM BillingAccount WHERE MemberGroupID=?",
        [purchase.MemberGroupID],
        c
      );
      const [rows] = await c.query(
        `SELECT * FROM BillingPurchase WHERE MemberGroupID=? AND State='APPLIED'
        ${require('./planChanges').enabled() ? `AND NOT EXISTS(SELECT 1 FROM BillingAccessReset R
          JOIN BillingIntent I ON I.IntentID=BillingPurchase.IntentID
          WHERE R.MemberGroupID=BillingPurchase.MemberGroupID AND R.PreservePaidAccess=0 AND I.AppliedAt<=R.ResetAt)` : ''}
        ORDER BY PaidAt,PurchaseID`,
        [purchase.MemberGroupID]
      );
      let end = base?.BaselineEndDate;
      for (const row of rows) end = renewalEnd(end, row.PaidAt);
      if(require('./planChanges').enabled())await c.query(`UPDATE BillingAccessReset SET PreviousEndDate=?
        WHERE MemberGroupID=? AND PreviousPlanID=? AND PreservePaidAccess=1 AND ResumedAt IS NULL`,[end||new Date(0),purchase.MemberGroupID,purchase.PlanID]);
      const current = await one(
        "SELECT PlanID FROM MemberGroupMaster WHERE MemberGroupID=?",
        [purchase.MemberGroupID],
        c
      );
      if (Number(current.PlanID) === Number(purchase.PlanID))
        await c.query(
          "UPDATE MemberGroupMaster SET PlanEndDate=?,IsPlanActive=1,AutoRenewal=0 WHERE MemberGroupID=?",
          [end || new Date(0), purchase.MemberGroupID]
        );
      await c.commit();
    } catch (e) {
      await c.rollback();
      throw e;
    } finally {
      c.release();
    }
  };
  const withLock = async (id, work) => {
    const c = await pool.getConnection();
    const name = `billing:${id}`;
    try {
      const locked = await one("SELECT GET_LOCK(?,10) AS Acquired", [name], c);
      if (!locked.Acquired)
        fail("Payment is being prepared. Please try again.", 409);
      return await scope.run(c, work);
    } finally {
      try {
        await c.query("SELECT RELEASE_LOCK(?)", [name]);
      } finally {
        c.release();
      }
    }
  };
  return {
    issueInvoiceNumber: (key, paidAt) => require('./invoice').issueInvoiceNumber(pool, key, paidAt),
    withLock,
    one,
    getIntent,
    getAccount,
    createIntent,
    latest,
    applied,
    attachRazorpay,
    geoForSignup,
    apply,
    revoke,
    query,
    byOrder: (order) =>
      one("SELECT * FROM BillingIntent WHERE ProviderOrderID=?", [order]),
    purchaseByToken: (token) =>
      one(
        "SELECT P.*,I.ProductID,I.BasePlanID,I.AccountID FROM BillingPurchase P JOIN BillingIntent I ON I.IntentID=P.IntentID WHERE P.ReceiptHash=?",
        [hash(`PLAY:${token}`)]
      ),
  };
};
module.exports = { createBillingRepository, parse };
