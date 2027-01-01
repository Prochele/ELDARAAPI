const { fail, number } = require('../utils/careWorkflow');
const { normalize } = require('./doctorSpeciality.service');

const selectionFrom = body => {
  if (!Object.prototype.hasOwnProperty.call(body, 'doctorSelectionType') &&
      !Object.prototype.hasOwnProperty.call(body, 'doctorAppointmentId')) return null; // Existing installed clients.
  if (body.doctorSelectionType === 'otc' && body.doctorAppointmentId == null)
    return { type: 'otc', appointmentId: null };
  if (body.doctorSelectionType !== 'doctor' || typeof body.doctorAppointmentId !== 'number')
    fail('Please select a doctor or OTC Medicines.');
  return { type: 'doctor', appointmentId: number(body.doctorAppointmentId) };
};
const schemaAvailable = async db => {
  const [rows] = await db.query(`SELECT TABLE_NAME,COLUMN_NAME FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA=DATABASE() AND ((TABLE_NAME='MedicineMaster' AND COLUMN_NAME IN
      ('DoctorAppointmentId','SpecialityID','DoctorSelectionSource')) OR
      (TABLE_NAME='MedicineSchedule' AND COLUMN_NAME='SpecialityID'))`);
  return rows.length === 4;
};
const doctorLabel = name => 'Dr. ' + String(name).trim().replace(/^(?:dr\.?\s+)+/i, '');
const createMedicineDoctorService = ({ pool }) => ({
  async list(patronId) {
    if (!await schemaAvailable(pool)) fail('Doctor selection is not available yet. Please retry later.', 503);
    const [rows] = await pool.query(`SELECT A.DoctorAppointmentId,A.DoctorName,A.SpecialityID,
      M.SpecialityName,A.HospitalName,A.Address,A.PhoneNumber
      FROM DoctorAppointment A JOIN AppointmentStatusMaster S ON S.StatusId=A.StatusId
      JOIN DoctorSpecialityMaster M ON M.SpecialityID=A.SpecialityID AND M.IsActive=1
      WHERE A.PatronId=? AND S.StatusName<>'Deleted'
      ORDER BY A.AppointmentDate DESC,A.AppointmentTime DESC,A.DoctorAppointmentId DESC`, [number(patronId)]);
    const seen = new Set(), result = [];
    for (const row of rows) {
      // Keep clinic/contact boundaries; do not collapse distinct doctors sharing a name.
      const key = JSON.stringify([normalize(doctorLabel(row.DoctorName)),row.SpecialityID,
        normalize(row.HospitalName),normalize(row.Address),String(row.PhoneNumber || '').replace(/\D/g, '')]);
      if (seen.has(key)) continue;
      seen.add(key);
      result.push({ DoctorAppointmentId: row.DoctorAppointmentId, SpecialityID: row.SpecialityID,
        DoctorName: doctorLabel(row.DoctorName), SpecialityName: row.SpecialityName,
        label: `${doctorLabel(row.DoctorName)} - ${row.SpecialityName}` });
    }
    return result.sort((a,b) => a.label.localeCompare(b.label, 'en') || a.DoctorAppointmentId-b.DoctorAppointmentId);
  },
  async save(data, selection, callExistingProcedure, attempt = 0) {
    let connection;
    try {
      connection = await pool.getConnection();
      if (!await schemaAvailable(connection)) fail('Doctor selection saving is not available yet. Nothing was saved.', 503);
      // The unchanged stored procedure returns no medicine ID. A repeatable snapshot
      // identifies only this transaction's new master row, even with concurrent saves.
      await connection.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
      await connection.beginTransaction();
      const [[baseline]] = await connection.query('SELECT COALESCE(MAX(MedicineId),0) lastId FROM MedicineMaster');
      let specialityId = null;
      if (selection.type === 'doctor') {
        const [rows] = await connection.query(`SELECT A.SpecialityID FROM DoctorAppointment A
          JOIN AppointmentStatusMaster S ON S.StatusId=A.StatusId
          JOIN DoctorSpecialityMaster M ON M.SpecialityID=A.SpecialityID AND M.IsActive=1
          WHERE A.DoctorAppointmentId=? AND A.PatronId=? AND S.StatusName<>'Deleted' FOR SHARE`,
          [selection.appointmentId, data.patronId]);
        if (rows.length !== 1) fail('That doctor is no longer available for this person. Please select again.');
        specialityId = rows[0].SpecialityID;
      }
      const result = await callExistingProcedure(connection);
      const [created] = await connection.query(`SELECT MedicineId FROM MedicineMaster
        WHERE MedicineId>? AND PatronId=? AND CreatedBy=?`, [baseline.lastId, data.patronId, data.createdBy]);
      if (created.length !== 1) throw new Error('Medicine link could not be confirmed');
      const medicineId = created[0].MedicineId;
      const [updated] = await connection.query(`UPDATE MedicineMaster SET DoctorAppointmentId=?,SpecialityID=?,DoctorSelectionSource=?
        WHERE MedicineId=? AND PatronId=?`, [selection.appointmentId, specialityId,
        selection.type === 'otc' ? 'otc' : 'selected_appointment', medicineId, data.patronId]);
      if (updated.affectedRows !== 1) throw new Error('Medicine link could not be saved');
      await connection.query('UPDATE MedicineSchedule SET SpecialityID=? WHERE MedicineId=? AND PatronId=?',
        [specialityId, medicineId, data.patronId]);
      await connection.commit();
      return result; // Preserve the existing response contract.
    } catch (error) {
      if (connection) await connection.rollback().catch(() => {});
      if (error.code === 'ER_LOCK_DEADLOCK' && attempt < 2) {
        // MySQL has rolled this transaction back; retry without duplicating a save.
        connection.release(); connection = null;
        return this.save(data, selection, callExistingProcedure, attempt + 1);
      }
      if (error.status) throw error;
      const safe = new Error('Medicine save could not be confirmed. Refresh your schedules before retrying.');
      safe.status = 503;
      safe.cause = { code: error.code || 'LINK_FAILED' };
      throw safe;
    } finally { if (connection) connection.release(); }
  },
});
module.exports = { createMedicineDoctorService, selectionFrom, schemaAvailable };
