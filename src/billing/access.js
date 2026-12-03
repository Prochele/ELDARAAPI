const { enabled } = require("./domain");
// Expiry changes paid capabilities, never authentication or access to existing records.
const requirePaidAccess = async (req, res, next) => {
  if (!enabled()) return next();
  try {
    const [rows] = await require("../config/db").query(
      `SELECT P.MonthlyPrice,M.PlanEndDate FROM UserMaster U JOIN MemberGroupMaster M ON M.MemberGroupID=U.MemberGroupID JOIN PlanMaster P ON P.PlanID=M.PlanID WHERE U.UserID=?`,
      [req.user.UserID]
    );
    if (
      Number(rows[0]?.MonthlyPrice) > 0 &&
      new Date(rows[0].PlanEndDate) <= new Date()
    )
      return res.status(402).json({
        success: false,
        message:
          "Your paid plan has expired. Renew it from Change Plan to use this feature.",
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
    !enabled() ||
    user.RoleCode !== "PTA" ||
    Number(user.UserID) === Number(patronId)
  )
    return;
  const [rows] = await pool.query(
    `SELECT P.MonthlyPrice,M.PlanEndDate FROM UserMaster U JOIN MemberGroupMaster M ON M.MemberGroupID=U.MemberGroupID JOIN PlanMaster P ON P.PlanID=M.PlanID WHERE U.UserID=?`,
    [user.UserID]
  );
  if (
    Number(rows[0]?.MonthlyPrice) > 0 &&
    new Date(rows[0].PlanEndDate) <= new Date()
  ) {
    const error = new Error(
      "Your paid plan has expired. Existing records remain available to view. Renew your plan to manage family health records."
    );
    error.status = 402;
    throw error;
  }
};
module.exports.assertPaidFamilyWrite = assertPaidFamilyWrite;
