const { expiredPaid, fail } = require("./domain");

// These allowances count registered PT accounts. The owner's Self is additional.
const LIMITS = Object.freeze({ BASIC: 0, STANDARD: 2, PREMIUM: 5 });
const entitlement = (plan, now = new Date()) => {
  const expired = expiredPaid(plan.MonthlyPrice, plan.PlanEndDate, now);
  const code = expired ? "BASIC" : plan.PlanCode;
  return { effectivePlanCode: code, patronLimit: LIMITS[code] ?? 0, expired };
};
const selectionIds = (value) => {
  if (value == null) return null;
  try {
    const ids = typeof value === "string" ? JSON.parse(value) : value;
    return Array.isArray(ids) ? ids.map(Number) : [];
  } catch {
    return [];
  }
};
const partition = (patrons, plan, selection = null, now = new Date()) => {
  const rights = entitlement(plan, now);
  const ids = selectionIds(selection);
  // Premium restores all five. Never arbitrarily choose people on a downgrade.
  const useSelection = rights.effectivePlanCode === "STANDARD" && ids !== null;
  const candidates = useSelection
    ? patrons.filter((p) => ids.includes(Number(p.UserID)))
    : patrons;
  const requiresSelection =
    rights.patronLimit > 0 && candidates.length > rights.patronLimit;
  const active =
    rights.patronLimit === 0 || requiresSelection ? [] : candidates;
  const activeIds = new Set(active.map((p) => Number(p.UserID)));
  return {
    ...rights,
    active,
    previous: patrons.filter((p) => !activeIds.has(Number(p.UserID))),
    requiresSelection,
    registeredCount: patrons.length,
    activeCount: active.length,
    canAdd: rights.patronLimit > active.length && !requiresSelection,
  };
};
const ownerPlan = async (db, userId, lock = false) => {
  const [rows] = await db.query(
    `SELECT U.MemberGroupID,P.PlanCode,P.MonthlyPrice,G.PlanEndDate
    FROM UserMaster U JOIN MemberGroupMaster G ON G.MemberGroupID=U.MemberGroupID
    JOIN PlanMaster P ON P.PlanID=G.PlanID WHERE U.UserID=? AND U.StatusID=1${
      lock ? " FOR UPDATE" : ""
    }`,
    [userId]
  );
  if (!rows[0]) fail("Active account plan not found.", 403);
  return rows[0];
};
const registeredPatrons = async (db, groupId, ownerId) => {
  const [rows] = await db.query(
    `SELECT U.UserID,U.FirstName,U.LastName,U.DOB,
    TIMESTAMPDIFF(YEAR,U.DOB,CURDATE()) AS Age FROM UserMaster U
    WHERE U.MemberGroupID=? AND U.UserID<>? AND U.StatusID=1 AND EXISTS(
      SELECT 1 FROM UserRoleMapping M JOIN RoleMaster R ON R.RoleID=M.RoleID
      WHERE M.UserID=U.UserID AND M.IsActive=1 AND R.RoleCode='PT') ORDER BY U.CreatedOn,U.UserID`,
    [groupId, ownerId]
  );
  return rows;
};
const overview = async (
  db,
  userId,
  { now = new Date(), lock = false } = {}
) => {
  const plan = await ownerPlan(db, userId, lock);
  const patrons = await registeredPatrons(db, plan.MemberGroupID, userId);
  const [chosen] = await db.query(
    "SELECT PatronIDs FROM PatronPlanSelection WHERE MemberGroupID=?",
    [plan.MemberGroupID]
  );
  const expiresIn = new Date(plan.PlanEndDate).getTime() - now.getTime();
  const refreshAfterMs = Number(plan.MonthlyPrice) > 0 && expiresIn > 0
    ? Math.min(expiresIn + 100, 86400000) : 0;
  return { ...partition(patrons, plan, chosen[0]?.PatronIDs, now), plan, refreshAfterMs };
};
const validateSelection = (patrons, plan, input) => {
  const cap = entitlement(plan).patronLimit;
  if (
    !Array.isArray(input) ||
    input.some((id) => !Number.isSafeInteger(id) || id <= 0)
  )
    fail("Select valid registered patrons.", 400);
  const ids = [...new Set(input)];
  const allowed = new Set(patrons.map((p) => Number(p.UserID)));
  if (
    ids.length !== input.length ||
    ids.some((id) => !allowed.has(id)) ||
    ids.length !== Math.min(cap, patrons.length)
  )
    fail(
      `Choose ${Math.min(
        cap,
        patrons.length
      )} registered patrons for this plan.`,
      409
    );
  return ids;
};
const saveSelection = (db, groupId, ids) =>
  db.query(
    `INSERT INTO PatronPlanSelection(MemberGroupID,PatronIDs,UpdatedAt)
  VALUES(?,?,UTC_TIMESTAMP(3)) ON DUPLICATE KEY UPDATE PatronIDs=VALUES(PatronIDs),UpdatedAt=VALUES(UpdatedAt)`,
    [groupId, JSON.stringify(ids)]
  );

const chooseActive = async (pool, userId, input) => {
  const c = await pool.getConnection();
  try {
    // Read the latest committed patron count after acquiring the group lock.
    await c.query("SET TRANSACTION ISOLATION LEVEL READ COMMITTED");
    await c.beginTransaction();
    const access = await overview(c, userId, { lock: true });
    if (access.effectivePlanCode !== "STANDARD")
      fail("Choose active patrons while using the Family plan.", 409);
    const ids = validateSelection(
      [...access.active, ...access.previous],
      access.plan,
      input
    );
    await saveSelection(c, access.plan.MemberGroupID, ids);
    await c.commit();
    return { activePatronIds: ids };
  } catch (error) {
    await c.rollback();
    throw error;
  } finally {
    c.release();
  }
};

const assignedPatrons = async (db, userId) => {
  const [rows] = await db.query(
    `SELECT DISTINCT U.UserID,U.FirstName,U.LastName,U.DOB,
    TIMESTAMPDIFF(YEAR,U.DOB,CURDATE()) AS Age FROM CaretakerPatronMapping CPM
    JOIN UserMaster U ON U.UserID=CPM.PatronId WHERE CPM.CaretakerId=? AND CPM.IsActive=1 AND U.StatusID=1
    AND EXISTS(SELECT 1 FROM CareAssignment A WHERE A.PatronID=U.UserID AND A.CaretakerID=CPM.CaretakerId
      AND A.State='active' AND A.FromDate<=DATE(CONVERT_TZ(UTC_TIMESTAMP(),'+00:00','+05:30'))
      AND (A.ToDate IS NULL OR A.ToDate>=DATE(CONVERT_TZ(UTC_TIMESTAMP(),'+00:00','+05:30'))))
    ORDER BY U.FirstName,U.LastName`,
    [userId]
  );
  return rows;
};
// Use the family's entitlement, not the caretaker's own subscription. Only the
// already-authorised assignment rows supplied by the caller can be returned.
const partitionAssigned = async (db, patrons, now = new Date()) => {
  if (!patrons.length) return { active: [], previous: [], refreshAfterMs: 0 };
  const [pairs] = await db.query(
    `SELECT P.UserID PatronID,O.UserID OwnerID FROM UserMaster P
    JOIN UserMaster O ON O.MemberGroupID=P.MemberGroupID AND O.StatusID=1
    WHERE P.UserID IN (?) AND P.StatusID=1 AND EXISTS(SELECT 1 FROM UserRoleMapping M
      JOIN RoleMaster R ON R.RoleID=M.RoleID WHERE M.UserID=O.UserID AND M.IsActive=1
      AND R.RoleCode IN ('PTA','PTASelf','PTAFamily')) ORDER BY (P.UserID=O.UserID) DESC,O.UserID`,
    [patrons.map((p) => Number(p.UserID))]
  );
  const owners = new Map();
  for (const pair of pairs)
    if (!owners.has(Number(pair.PatronID)))
      owners.set(Number(pair.PatronID), Number(pair.OwnerID));
  const groups = new Map(
    await Promise.all(
      [...new Set(owners.values())].map(async (id) => [
        id,
        await overview(db, id, { now }),
      ])
    )
  );
  const active = patrons.filter((p) => {
    const id = Number(p.UserID),
      owner = owners.get(id);
    return (
      owner === id ||
      groups.get(owner)?.active.some((item) => Number(item.UserID) === id)
    );
  });
  const activeIds = new Set(active.map((p) => Number(p.UserID)));
  const times = [...groups.values()]
    .filter((a) => Number(a.plan.MonthlyPrice) > 0)
    .map((a) => new Date(a.plan.PlanEndDate).getTime() - now.getTime())
    .filter((ms) => ms > 0);
  return {
    active,
    previous: patrons.filter((p) => !activeIds.has(Number(p.UserID))),
    refreshAfterMs: times.length ? Math.min(...times, 86400000) + 100 : 0,
  };
};
const overviewForUser = async (db, user) => {
  if (user.RoleCode !== "CT") return overview(db, user.UserID);
  const patrons = await assignedPatrons(db, user.UserID);
  const result = await partitionAssigned(db, patrons);
  return {
    ...result,
    effectivePlanCode: "ASSIGNED",
    patronLimit: null,
    canAdd: false,
    requiresSelection: false,
    registeredCount: patrons.length,
    activeCount: result.active.length,
  };
};

module.exports = {
  LIMITS,
  entitlement,
  partition,
  ownerPlan,
  registeredPatrons,
  overview,
  validateSelection,
  saveSelection,
  chooseActive,
  assignedPatrons,
  partitionAssigned,
  overviewForUser,
};
