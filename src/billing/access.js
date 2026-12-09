const { entitlement, overviewForUser, ownerPlan } = require("./patronAccess");
const { fail } = require("./domain");
// Standard is a free family plan; Basic and expired paid plans allow Self only.
const requirePatronRegistration = async (req, res, next) => {
  try {
    const plan = await ownerPlan(require("../config/db"), req.user.UserID);
    if (entitlement(plan).patronLimit === 0)
      return res
        .status(402)
        .json({
          success: false,
          code: "PLAN_LIMIT",
          message:
            "Your current plan allows Self only. Open Change Plan for family access.",
        });
    next();
  } catch (error) {
    next(error);
  }
};
const assertPaidFamilyWrite = async (pool, user, patronId) => {
  if (
    !["PTA", "PTASelf", "PTAFamily", "CT"].includes(user.RoleCode) ||
    Number(user.UserID) === Number(patronId)
  )
    return;
  const access = await overviewForUser(pool, user);
  if (!access.active.some((p) => Number(p.UserID) === Number(patronId)))
    fail(
      "View only — this patron is outside your current plan. Change your plan or active patron selection to manage their records.",
      402
    );
};
module.exports = {
  requirePatronRegistration,
  requirePaidAccess: requirePatronRegistration,
  assertPaidFamilyWrite,
};
