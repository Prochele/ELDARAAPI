const { randomUUID } = require("node:crypto");
const { POLICY_VERSION, fail } = require("../privacy/domain");
const enabled = () => process.env.PLAN_CONTROLS_ENABLED === "true";
const sameDate = (a, b) =>
  (a == null && b == null) ||
  (a != null && b != null && new Date(a).getTime() === new Date(b).getTime());

const changeToFree = async (pool, userId, planId, confirmation, activePatronIds) => {
  const c = await pool.getConnection();
  try {
    // Read the latest committed patron count after acquiring the group lock.
    await c.query('SET TRANSACTION ISOLATION LEVEL READ COMMITTED');
    await c.beginTransaction();
    const [users] = await c.query(
      `SELECT U.MemberGroupID,R.RoleCode FROM UserMaster U
      JOIN UserRoleMapping M ON M.UserID=U.UserID AND M.IsActive=1
      JOIN RoleMaster R ON R.RoleID=M.RoleID WHERE U.UserID=? AND U.StatusID=1 LIMIT 1`,
      [userId],
    );
    const user = users[0];
    if (!user || user.RoleCode !== "PTA")
      fail("Only the appropriate account owner can change this plan.", 403);
    const [groups] = await c.query(
      `SELECT G.PlanID,G.PlanStartDate,G.PlanEndDate,P.PlanCode,P.MonthlyPrice FROM MemberGroupMaster G
      JOIN PlanMaster P ON P.PlanID=G.PlanID WHERE G.MemberGroupID=? FOR UPDATE`,
      [user.MemberGroupID],
    );
    const current = groups[0];
    const [plans] = await c.query(
      "SELECT PlanID,MonthlyPrice,PlanCode FROM PlanMaster WHERE PlanID=? AND IsActive=1",
      [planId],
    );
    const target = plans[0];
    if (!current || !target || Number(target.MonthlyPrice) !== 0)
      fail("Select an available free plan.");
    if (user.RoleCode !== (target.PlanCode === "CT_PRO" ? "CT" : "PTA"))
      fail("This plan is not available for your account role.", 403);
    if (Number(current.PlanID) === Number(planId))
      fail("Your account already uses this plan.", 409);
    const patronAccess = require('./patronAccess');
    const registered = await patronAccess.registeredPatrons(c, user.MemberGroupID, userId);
    let selected = [];
    if (target.PlanCode === 'STANDARD') {
      selected = activePatronIds === undefined && registered.length <= 2
        ? registered.map(p => Number(p.UserID))
        : patronAccess.validateSelection(registered, target, activePatronIds);
    }
    // The selection and plan change share a transaction; a stale registration
    // or another owner's IDs cannot consume or expose the two Family slots.
    await patronAccess.saveSelection(c, user.MemberGroupID, selected);
    if (Number(current.MonthlyPrice) > 0) {
      if (!confirmation || confirmation.noticeVersion !== POLICY_VERSION)
        fail(
          "Update ELDARA and confirm the current paid-to-free warning before changing your plan.",
          409,
        );
      if (
        confirmation.planCode !== current.PlanCode ||
        !sameDate(confirmation.planEndDate, current.PlanEndDate)
      )
        fail(
          "Your plan or expiry changed. Refresh and read the warning again before switching.",
          409,
        );
    }
    // Choosing free suspends feature access; the paid clock keeps running.
    // Preserve the original entitlement and financial baseline for safe resume
    // and later refund reconciliation. Never create a fresh paid month here.
    if (Number(current.MonthlyPrice) > 0) {
      await c.query(
        `INSERT IGNORE INTO BillingAccount(MemberGroupID,AccountID,BaselineEndDate,BaselinePlanID)
        VALUES(?,?,?,?)`,
        [
          user.MemberGroupID,
          require("./domain").hash(`eldara-group:${user.MemberGroupID}`),
          current.PlanEndDate,
          current.PlanID,
        ],
      );
      await c.query(
        `INSERT INTO BillingAccessReset(MemberGroupID,ResetAt,PreviousPlanID,PreviousEndDate,ChangedBy,PreservePaidAccess,PreviousStartDate,ResumedAt)
        VALUES(?,UTC_TIMESTAMP(3),?,?,?,1,?,NULL) ON DUPLICATE KEY UPDATE ResetAt=UTC_TIMESTAMP(3),
        PreviousPlanID=VALUES(PreviousPlanID),PreviousEndDate=VALUES(PreviousEndDate),ChangedBy=VALUES(ChangedBy),
        PreservePaidAccess=1,PreviousStartDate=VALUES(PreviousStartDate),ResumedAt=NULL`,
        [
          user.MemberGroupID,
          current.PlanID,
          current.PlanEndDate,
          userId,
          current.PlanStartDate,
        ],
      );
    }
    await c.query(
      `UPDATE MemberGroupMaster SET PlanID=?,PlanStartDate=UTC_TIMESTAMP(),PlanEndDate=NULL,
      AutoRenewal=0,IsPlanActive=1,UpdatedBy=?,UpdatedDate=UTC_TIMESTAMP() WHERE MemberGroupID=?`,
      [planId, userId, user.MemberGroupID],
    );
    await c.query(
      `INSERT INTO PlanChangeEvent(EventID,UserID,MemberGroupID,PreviousPlanID,NewPlanID,PreviousEndDate,NoticeVersion,ChangedAt)
      VALUES(?,?,?,?,?,?,?,UTC_TIMESTAMP(3))`,
      [
        randomUUID(),
        userId,
        user.MemberGroupID,
        current.PlanID,
        planId,
        current.PlanEndDate,
        POLICY_VERSION,
      ],
    );
    await c.commit();
    return {
      IsSuccess: 1,
      Message:
        "Your account now uses the free plan. Existing records were not deleted. No refund was initiated.",
      MemberGroupID: user.MemberGroupID,
      PlanID: planId,
    };
  } catch (e) {
    await c.rollback();
    throw e;
  } finally {
    c.release();
  }
};
const resumablePaidAccess = async (pool, userId) => {
  const [rows] = await pool.query(
    `SELECT P.PlanID planId,P.PlanCode planCode,P.PlanName planName,R.PreviousEndDate expiresAt
    FROM UserMaster U JOIN MemberGroupMaster G ON G.MemberGroupID=U.MemberGroupID
    JOIN PlanMaster CurrentPlan ON CurrentPlan.PlanID=G.PlanID
    JOIN BillingAccessReset R ON R.MemberGroupID=G.MemberGroupID AND R.PreservePaidAccess=1 AND R.ResumedAt IS NULL
    JOIN PlanMaster P ON P.PlanID=R.PreviousPlanID AND P.IsActive=1 AND P.MonthlyPrice>0
    WHERE U.UserID=? AND U.StatusID=1 AND CurrentPlan.MonthlyPrice=0 AND R.PreviousEndDate>UTC_TIMESTAMP(3) LIMIT 1`,
    [userId],
  );
  if (!rows[0]) return null;
  return {
    ...rows[0],
    planId: Number(rows[0].planId),
    expiresAt: new Date(rows[0].expiresAt).toISOString(),
  };
};
const resumePaidAccess = async (pool, userId, planId) => {
  if (!enabled())
    fail(
      "Plan restoration is temporarily unavailable. Your current plan is unchanged.",
      503,
    );
  const c = await pool.getConnection();
  try {
    // Read the latest committed patron count after acquiring the group lock.
    await c.query('SET TRANSACTION ISOLATION LEVEL READ COMMITTED');
    await c.beginTransaction();
    const [users] = await c.query(
      `SELECT U.MemberGroupID,R.RoleCode FROM UserMaster U
      JOIN UserRoleMapping M ON M.UserID=U.UserID AND M.IsActive=1 JOIN RoleMaster R ON R.RoleID=M.RoleID
      WHERE U.UserID=? AND U.StatusID=1 LIMIT 1`,
      [userId],
    );
    const user = users[0];
    if (!user || user.RoleCode !== "PTA")
      fail("Only the account owner can restore this plan.", 403);
    const [groups] = await c.query(
      `SELECT G.PlanID,G.PlanEndDate,P.MonthlyPrice FROM MemberGroupMaster G JOIN PlanMaster P ON P.PlanID=G.PlanID
      WHERE G.MemberGroupID=? FOR UPDATE`,
      [user.MemberGroupID],
    );
    const [saved] = await c.query(
      "SELECT * FROM BillingAccessReset WHERE MemberGroupID=? FOR UPDATE",
      [user.MemberGroupID],
    );
    const prior = saved[0],
      group = groups[0];
    if (
      !prior?.PreservePaidAccess ||
      Number(prior.PreviousPlanID) !== Number(planId)
    )
      fail("No matching preserved paid access was found.", 409);
    if (
      prior.ResumedAt &&
      Number(group?.PlanID) === Number(planId) &&
      group.PlanEndDate &&
      new Date(group.PlanEndDate) > new Date()
    ) {
      await c.commit();
      return {
        IsSuccess: 1,
        Message:
          "Your paid plan is already active. No additional payment was taken.",
        existing: true,
      };
    }
    if (
      !group ||
      Number(group.MonthlyPrice) !== 0 ||
      prior.ResumedAt ||
      !prior.PreviousEndDate ||
      new Date(prior.PreviousEndDate) <= new Date()
    )
      fail(
        "The preserved paid period is no longer available. Refresh your plan before making a new payment.",
        409,
      );
    const [plans] = await c.query(
      "SELECT PlanID FROM PlanMaster WHERE PlanID=? AND IsActive=1 AND MonthlyPrice>0",
      [planId],
    );
    if (!plans.length) fail("That paid plan is unavailable.", 409);
    await c.query(
      `UPDATE MemberGroupMaster SET PlanID=?,PlanStartDate=COALESCE(?,PlanStartDate),PlanEndDate=?,
      AutoRenewal=0,IsPlanActive=1,UpdatedBy=?,UpdatedDate=UTC_TIMESTAMP() WHERE MemberGroupID=?`,
      [
        planId,
        prior.PreviousStartDate,
        prior.PreviousEndDate,
        userId,
        user.MemberGroupID,
      ],
    );
    await c.query(
      "UPDATE BillingAccessReset SET ResumedAt=UTC_TIMESTAMP(3) WHERE MemberGroupID=?",
      [user.MemberGroupID],
    );
    await c.query(
      `INSERT INTO PlanChangeEvent(EventID,UserID,MemberGroupID,PreviousPlanID,NewPlanID,PreviousEndDate,NoticeVersion,ChangedAt)
      VALUES(?,?,?,?,?,?,?,UTC_TIMESTAMP(3))`,
      [
        randomUUID(),
        userId,
        user.MemberGroupID,
        group.PlanID,
        planId,
        prior.PreviousEndDate,
        POLICY_VERSION,
      ],
    );
    await c.commit();
    return {
      IsSuccess: 1,
      Message:
        "Remaining paid access restored. No additional payment was taken.",
      planEndDate: prior.PreviousEndDate,
    };
  } catch (e) {
    await c.rollback();
    throw e;
  } finally {
    c.release();
  }
};
module.exports = {
  enabled,
  changeToFree,
  sameDate,
  resumablePaidAccess,
  resumePaidAccess,
};
