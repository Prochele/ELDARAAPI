const { enabled, expiredPaid } = require("./domain");
// Expiry changes paid capabilities, never authentication or access to existing records.
const requirePaidAccess = async (req, res, next) => {
  if (!enabled() && !require('./planChanges').enabled()) return next();
  try {
    const [rows] = await require("../config/db").query(
      `SELECT P.MonthlyPrice,M.PlanEndDate${require('./planChanges').enabled()?',P.PlanCode':''} FROM UserMaster U JOIN MemberGroupMaster M ON M.MemberGroupID=U.MemberGroupID JOIN PlanMaster P ON P.PlanID=M.PlanID WHERE U.UserID=?`,
      [req.user.UserID]
    );
    if (
      (enabled() && expiredPaid(rows[0]?.MonthlyPrice,rows[0]?.PlanEndDate)) ||
      (require('./planChanges').enabled() && rows[0]?.PlanCode === 'BASIC')
    )
      return res.status(402).json({
        success: false,
        message:
          "A current paid family plan is required for this feature. Open Change Plan to continue.",
        code: "PLAN_EXPIRED",
      });
    next();
  } catch (e) {
    next(e);
  }
};
module.exports = { requirePaidAccess };

// Reading existing family records remains available after expiry. New paid family
// actions must be rejected on the server even if an older app exposes the button.
const assertPaidFamilyWrite = async (pool, user, patronId) => {
  if (
    (!enabled() && !require('./planChanges').enabled()) ||
    user.RoleCode !== "PTA" ||
    Number(user.UserID) === Number(patronId)
  )
    return;
  const [rows] = await pool.query(
    `SELECT P.MonthlyPrice,M.PlanEndDate${require('./planChanges').enabled()?',P.PlanCode':''} FROM UserMaster U JOIN MemberGroupMaster M ON M.MemberGroupID=U.MemberGroupID JOIN PlanMaster P ON P.PlanID=M.PlanID WHERE U.UserID=?`,
    [user.UserID]
  );
  if (
    (enabled() && expiredPaid(rows[0]?.MonthlyPrice,rows[0]?.PlanEndDate)) ||
      (require('./planChanges').enabled() && rows[0]?.PlanCode === 'BASIC')
  ) {
    const error = new Error(
      "A current paid family plan is required to manage family health records. Existing records remain available to view."
    );
    error.status = 402;
    throw error;
  }
};
module.exports.assertPaidFamilyWrite = assertPaidFamilyWrite;
