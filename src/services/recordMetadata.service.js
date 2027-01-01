const { number, fail } = require('../utils/careWorkflow');
const { historyAvailable } = require('./doctorFeedbackHistory');
const query = async (db, sql, args = []) => (await db.query({ sql, dateStrings: true }, args))[0];
const sqlTime = date => date.toISOString().replace('T', ' ').replace('Z', '');
const utcISO = value => value == null ? null : value instanceof Date ? value.toISOString() : `${String(value).replace(' ', 'T').replace(/Z$/, '')}Z`;
const measuredTime = (value, now) => {
  if (value == null) return null;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value) || !Number.isFinite(Date.parse(value)))
    fail('Use a valid measured date and time.');
  const date = new Date(value);
  if (date.toISOString() !== value || date.getUTCFullYear() < 1000 || date > now) fail('The measured date/time must be valid and cannot be in the future.');
  return sqlTime(date);
};
const createRecordMetadataService = ({ pool, clock = () => new Date() }) => {
  const capabilities = async (db = pool) => {
    const rows = await query(db, `SELECT TABLE_NAME,COLUMN_NAME FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA=DATABASE() AND ((TABLE_NAME='Vitals' AND COLUMN_NAME='MeasuredAtUTC') OR
      (TABLE_NAME='DoctorAppointment' AND COLUMN_NAME IN ('FeedbackEnteredBy','FeedbackEnteredAtUTC','FeedbackUpdatedBy','FeedbackUpdatedAtUTC')))`);
    return { version: 1, measuredAt: rows.some(r => r.TABLE_NAME === 'Vitals'),
      feedbackAttribution: rows.filter(r => r.TABLE_NAME === 'DoctorAppointment').length === 4 };
  };
  const atomic = async (db, fn) => {
    // A privacy-version transaction may supply an existing connection. Never
    // commit it here; the caller also owns its archived-version write.
    if (typeof db.getConnection !== 'function') return fn(db);
    const connection = await db.getConnection();
    try { await connection.beginTransaction(); const result = await fn(connection); await connection.commit(); return result; }
    catch (error) { await connection.rollback(); throw error; } finally { connection.release(); }
  };
  const safeWrite = async run => {
    try { return await run(); } catch (error) {
      if (error.status) throw error;
      fail('Save could not be confirmed. Refresh the records before retrying.', 503);
    }
  };
  return {
    capabilities,
    async feedback(id, feedback, actor, db = pool) {
      id = number(id); actor = number(actor);
      if (typeof feedback !== 'string' || !feedback.trim() || feedback.length > 500) fail('Feedback must contain 1 to 500 characters.');
      return safeWrite(() => atomic(db, async connection => {
        if (!(await capabilities(connection)).feedbackAttribution || !await historyAvailable(connection))
          fail('Feedback history recording is not available yet. Nothing was saved.', 503);
        const [row] = await query(connection, `SELECT DoctorAppointmentId,AppointmentDate,AppointmentTime,Feedback,
          FeedbackEnteredBy,FeedbackEnteredAtUTC,FeedbackUpdatedBy,FeedbackUpdatedAtUTC,StatusId
          FROM DoctorAppointment WHERE DoctorAppointmentId=? FOR UPDATE`, [id]);
        if (!row) fail('Appointment not found.', 404);
        const now = clock();
        const appointmentAt = Date.parse(`${row.AppointmentDate}T${row.AppointmentTime}+05:30`);
        if (!Number.isFinite(appointmentAt)) fail('The appointment date/time is unavailable. Feedback was not saved.');
        if (appointmentAt > now.getTime())
          fail('Feedback can be submitted only after the appointment date and time is completed.');
        const statuses = await query(connection, 'SELECT StatusId,StatusName FROM AppointmentStatusMaster WHERE StatusId=? OR StatusName=?', [row.StatusId, 'Completed']);
        if (statuses.some(s => s.StatusId === row.StatusId && s.StatusName === 'Deleted')) fail('Appointment not found.', 404);
        const completed = statuses.find(s => s.StatusName === 'Completed');
        if (!completed) fail('Completed status not found.', 503);
        // The parent lock serialises saves and identical concurrent retries.
        const [latest] = await query(connection, `SELECT Feedback FROM DoctorAppointmentFeedback
          WHERE DoctorAppointmentId=? ORDER BY FeedbackId DESC LIMIT 1 FOR UPDATE`, [id]);
        if ((latest ? latest.Feedback : row.Feedback) === feedback) return { Message: 'Feedback added successfully' };
        // Preserve the current legacy value once, including only metadata that
        // was actually recorded. Its appointment date is never invented as entry time.
        if (!latest && row.Feedback != null && String(row.Feedback).trim())
          await query(connection, `INSERT INTO DoctorAppointmentFeedback
            (DoctorAppointmentId,Feedback,EnteredBy,EnteredAtUTC,IsLegacy) VALUES(?,?,?,?,1)`,
          [id,row.Feedback,row.FeedbackUpdatedAtUTC ? row.FeedbackUpdatedBy : row.FeedbackEnteredBy,
            row.FeedbackUpdatedAtUTC || row.FeedbackEnteredAtUTC]);
        await query(connection, `INSERT INTO DoctorAppointmentFeedback
          (DoctorAppointmentId,Feedback,EnteredBy,EnteredAtUTC) VALUES(?,?,?,?)`, [id,feedback,actor,sqlTime(now)]);
        // Keep the original feedback/metadata untouched. GET projects the latest
        // history entry into the existing response fields for old/new clients.
        await query(connection, 'UPDATE DoctorAppointment SET StatusId=? WHERE DoctorAppointmentId=?', [completed.StatusId,id]);
        return { Message: 'Feedback added successfully' };
      }));
    },
    async insertVitals(data) {
      const actor = number(data.createdBy), target = number(data.patronId), now = clock();
      const measuredAt = measuredTime(data.measuredAt, now);
      return safeWrite(() => atomic(pool, async connection => {
        if (!(await capabilities(connection)).measuredAt) fail('Measured-date recording is not available yet. Nothing was saved.', 503);
        const result = await query(connection, `INSERT INTO Vitals(PatronId,Temperature,SystolicBP,DiastolicBP,Pulse,
          BloodSugar,OxygenSaturation,HeartRate,RespiratoryRate,RecordedAt,CreatedBy,MeasuredAtUTC)
          VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`, [target, data.temperature ?? null, data.systolicBP ?? null, data.diastolicBP ?? null,
          data.pulse ?? null, data.bloodSugar ?? null, data.oxygenSaturation ?? null, data.heartRate ?? null,
          data.respiratoryRate ?? null, sqlTime(now), actor, measuredAt]);
        return Number(result.insertId);
      }));
    },
    async feedbackDetails(ids, patronId) {
      if (!ids.length || !(await capabilities()).feedbackAttribution) return [];
      if (await historyAvailable(pool)) return query(pool, `SELECT A.DoctorAppointmentId,
        CASE WHEN F.FeedbackId IS NOT NULL THEN F.Feedback ELSE A.Feedback END Feedback,
        CASE WHEN F.FeedbackId IS NOT NULL THEN F.EnteredBy ELSE
          CASE WHEN A.FeedbackUpdatedAtUTC IS NOT NULL THEN A.FeedbackUpdatedBy ELSE A.FeedbackEnteredBy END END FeedbackEnteredBy,
        CASE WHEN F.FeedbackId IS NOT NULL THEN F.EnteredAtUTC ELSE COALESCE(A.FeedbackUpdatedAtUTC,A.FeedbackEnteredAtUTC) END FeedbackEnteredAtUTC,
        NULL FeedbackUpdatedBy,NULL FeedbackUpdatedAtUTC,NULL FeedbackUpdatedByName,
        NULLIF(TRIM(CONCAT_WS(' ',E.FirstName,E.LastName)),'') FeedbackEnteredByName
        FROM DoctorAppointment A LEFT JOIN DoctorAppointmentFeedback F ON F.FeedbackId=(
          SELECT L.FeedbackId FROM DoctorAppointmentFeedback L WHERE L.DoctorAppointmentId=A.DoctorAppointmentId
          ORDER BY L.FeedbackId DESC LIMIT 1)
        LEFT JOIN UserMaster E ON E.UserID=CASE WHEN F.FeedbackId IS NOT NULL THEN F.EnteredBy ELSE
          CASE WHEN A.FeedbackUpdatedAtUTC IS NOT NULL THEN A.FeedbackUpdatedBy ELSE A.FeedbackEnteredBy END END
        WHERE A.PatronId=? AND A.DoctorAppointmentId IN (${ids.map(() => '?').join(',')})`, [patronId,...ids]);
      return query(pool, `SELECT A.DoctorAppointmentId,A.FeedbackEnteredBy,A.FeedbackEnteredAtUTC,A.FeedbackUpdatedBy,A.FeedbackUpdatedAtUTC,
        NULLIF(TRIM(CONCAT_WS(' ',E.FirstName,E.LastName)),'') FeedbackEnteredByName,
        NULLIF(TRIM(CONCAT_WS(' ',U.FirstName,U.LastName)),'') FeedbackUpdatedByName
        FROM DoctorAppointment A LEFT JOIN UserMaster E ON E.UserID=A.FeedbackEnteredBy
        LEFT JOIN UserMaster U ON U.UserID=A.FeedbackUpdatedBy
        WHERE A.PatronId=? AND A.DoctorAppointmentId IN (${ids.map(() => '?').join(',')})`, [patronId, ...ids]);
    },
    async vitalDetails(ids, patronId) {
      if (!ids.length || !(await capabilities()).measuredAt) return [];
      return query(pool, `SELECT VitalId,MeasuredAtUTC,RecordedAt FROM Vitals WHERE PatronId=? AND VitalId IN (${ids.map(() => '?').join(',')})`, [patronId, ...ids]);
    },
  };
};
module.exports = { createRecordMetadataService, measuredTime, utcISO };
