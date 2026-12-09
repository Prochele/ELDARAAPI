const db = require('../config/db');

const createPatron = data => require('../billing/patronRegistration').createRegisteredPatron(db, data);

const getPatronList = async (userId, roleCode) => {

  if (roleCode === 'CT') return require('../billing/patronAccess').assignedPatrons(db, userId);

  const sql = `CALL sp_get_patron_list(?)`;

  const [rows] = await db.query(sql, [userId]);

  return rows[0];

};

/* ================= DELETE PATRON ================= */

const deletePatron = async (ptaUserId, patronId) => {

  const [rows] = await require('../privacy/restrictedRetention').journalPatch(db,{table:'UserMaster',where:'UserID=?',args:[patronId],
    mutate:connection=>connection.query('CALL sp_delete_patron(?, ?)',[ptaUserId,patronId])});

  return rows[0][0];
};

/* ================= GET PATRON DETAILS ================= */

const getPatronDetails = async (ptaUserId, patronId) => {

  const [rows] = await db.query(
    `CALL sp_get_patron_details(?, ?)`,
    [ptaUserId, patronId]
  );

  return rows[0][0];
};

/* ================= CHECK PATRON LIMIT ================= */

const checkPatronLimit = async (ptaUserId) => {

  const access = await require('../billing/patronAccess').overview(db, ptaUserId);
  return { PatronCount: access.activeCount, PatronLimit: access.patronLimit,
    RegisteredPatronCount: access.registeredCount, PreviousPatronCount: access.previous.length,
    LimitReached: !access.canAdd, RequiresPatronSelection: access.requiresSelection,
    EffectivePlanCode: access.effectivePlanCode };

};

module.exports = {
  createPatron,
  getPatronList,
  getPatronDetails,
  deletePatron,
  checkPatronLimit
};
