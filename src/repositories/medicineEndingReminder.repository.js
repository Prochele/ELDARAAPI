const { createHash } = require('node:crypto');
const db = require('../config/db');
const { createMorningReminderRepository } = require('./morningReminder.repository');
const { plusDays } = require('../utils/medicineEndingReminder.util');
const hash = value => createHash('sha256').update(value).digest('hex');

const createMedicineEndingReminderRepository = (pool = db) => {
  const deliveries = createMorningReminderRepository(pool);
  const endingSQL = `SELECT M.MedicineId, M.PatronId, M.MedicineName,
    CONCAT_WS(' ', P.FirstName, P.LastName) PatronName, ? EndDate
    FROM MedicineMaster M JOIN UserMaster P ON P.UserID=M.PatronId AND P.StatusID=1
    WHERE COALESCE(M.IsDeleted,0)=0
      AND EXISTS(SELECT 1 FROM MedicineSchedule S WHERE S.MedicineId=M.MedicineId
        AND S.PatronId=M.PatronId AND COALESCE(S.IsDeleted,0)=0 AND S.ScheduleDate=?)
      AND NOT EXISTS(SELECT 1 FROM MedicineSchedule S WHERE S.MedicineId=M.MedicineId
        AND S.PatronId=M.PatronId AND COALESCE(S.IsDeleted,0)=0 AND S.ScheduleDate>?)`;
  const findMedicines = async (date, medicineId) => {
    const tomorrow = plusDays(date, 1);
    const [rows] = await pool.query({ sql: endingSQL +
      (medicineId === undefined ? ' ORDER BY M.MedicineId' : ' AND M.MedicineId=?'), dateStrings: true },
    [tomorrow, tomorrow, tomorrow, ...(medicineId === undefined ? [] : [medicineId])]);
    return rows;
  };
  const findRecipients = async (patronId, date) => {
    const [rows] = await pool.query(`SELECT DISTINCT R.UserID RecipientID
      FROM UserMaster P JOIN UserMaster R ON R.StatusID=1
      WHERE P.UserID=? AND P.StatusID=1 AND EXISTS(
        SELECT 1 FROM UserRoleMapping UR JOIN RoleMaster RM ON RM.RoleID=UR.RoleID
        WHERE UR.UserID=R.UserID AND UR.IsActive=1 AND (
          (R.UserID=P.UserID AND RM.RoleCode IN ('PT','PTA','PTASelf','PTAFamily')) OR
          (RM.RoleCode IN ('PTA','PTASelf','PTAFamily') AND P.MemberGroupID IS NOT NULL
            AND R.MemberGroupID=P.MemberGroupID AND EXISTS(
              SELECT 1 FROM UserRoleMapping PR JOIN RoleMaster PM ON PM.RoleID=PR.RoleID
              WHERE PR.UserID=P.UserID AND PR.IsActive=1 AND PM.RoleCode='PT')) OR
          (RM.RoleCode='CT' AND EXISTS(SELECT 1 FROM CareAssignment A
            WHERE A.PatronID=P.UserID AND A.CaretakerID=R.UserID AND A.State='active'
              AND A.FromDate<=? AND (A.ToDate IS NULL OR A.ToDate>=?))
            AND EXISTS(SELECT 1 FROM CaretakerPatronMapping C
              WHERE C.PatronId=P.UserID AND C.CaretakerId=R.UserID AND C.IsActive=1))
        )) ORDER BY R.UserID`, [patronId, date, date]);
    return rows;
  };
  const findDevices = async recipientId => {
    const [rows] = await pool.query(`SELECT DISTINCT D.DeviceUUID,D.PushToken,D.Platform
      FROM UserDeviceInfo D JOIN UserMaster U ON U.UserID=D.UserID AND U.StatusID=1
      JOIN MedicineEndingReminderDevices E ON E.DeviceUUID=D.DeviceUUID AND E.UserID=D.UserID
        AND E.PushTokenHash=SHA2(D.PushToken,256)
      JOIN ScheduleReminderDevices R ON R.DeviceUUID=E.DeviceUUID AND R.UserID=E.UserID
        AND R.PushTokenHash=E.PushTokenHash AND R.SessionTokenHash=E.SessionTokenHash
      LEFT JOIN UserNotificationPreferences N ON N.UserID=D.UserID
      WHERE D.UserID=? AND D.Platform IN ('ANDROID','IOS') AND D.PushToken IS NOT NULL AND D.PushToken<>''
        AND COALESCE(N.MedicineReminderNotificationsEnabled,1)=1
        AND EXISTS(SELECT 1 FROM UserTokens T WHERE T.UserID=D.UserID AND T.IsActive=1
          AND SHA2(T.AccessToken,256)=E.SessionTokenHash)`, [recipientId]);
    return rows;
  };
  return {
    findMedicines, findRecipients, findDevices,
    async registerDevice(userId, deviceUUID, pushToken, supported, sessionToken) {
      if (!supported) {
        await pool.query('DELETE FROM MedicineEndingReminderDevices WHERE DeviceUUID=?', [deviceUUID]);
        return;
      }
      await pool.query(`INSERT INTO MedicineEndingReminderDevices(DeviceUUID,UserID,PushTokenHash,SessionTokenHash)
        VALUES(?,?,?,?) ON DUPLICATE KEY UPDATE UserID=VALUES(UserID),PushTokenHash=VALUES(PushTokenHash),
        SessionTokenHash=VALUES(SessionTokenHash),UpdatedOn=UTC_TIMESTAMP()`,
      [deviceUUID,userId,hash(pushToken),hash(sessionToken)]);
    },
    async currentDelivery(medicineId, patronId, recipientId, device, date) {
      const current = (await findMedicines(date, medicineId))[0];
      if (!current || String(current.PatronId) !== String(patronId)) return null;
      if (!(await findRecipients(patronId, date)).some(r => String(r.RecipientID) === String(recipientId))) return null;
      const registered = (await findDevices(recipientId)).some(d =>
        d.DeviceUUID === device.DeviceUUID && d.PushToken === device.PushToken && d.Platform === device.Platform);
      return registered ? current : null;
    },
    claim: deliveries.claim, complete: deliveries.complete, fail: deliveries.fail,
  };
};

module.exports = { createMedicineEndingReminderRepository };
