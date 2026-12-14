const { fail } = require('../utils/careWorkflow');

// Reviewed legacy labels only. No fuzzy matching of medical specialties.
const legacyAliases = Object.freeze({
  cardio: 'Cardiology', cardiologist: 'Cardiology',
  general: 'General Medicine', gp: 'General Medicine',
  ent: 'ENT (Otorhinolaryngology)', eye: 'Ophthalmology',
  gastroenterologist: 'Gastroenterology', neurologist: 'Neurology',
  ortho: 'Orthopaedics', dentist: 'Dentistry',
});
const normalize = value => String(value || '').trim().replace(/\s+/g, ' ').toLowerCase();
const schemaAvailable = async db => {
  const [rows] = await db.query(`SELECT COLUMN_NAME FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='DoctorAppointment' AND COLUMN_NAME='SpecialityID'`);
  return rows.length === 1;
};

const createDoctorSpecialityService = ({ pool }) => ({
  async legacyLinkForUpdate(id, data) {
    if (!Object.prototype.hasOwnProperty.call(data, 'Specialist') || !await schemaAvailable(pool)) return {};
    const [current] = await pool.query('SELECT Specialist,SpecialityID FROM DoctorAppointment WHERE DoctorAppointmentId=?', [id]);
    if (!current.length || normalize(current[0].Specialist) === normalize(data.Specialist)) return {};
    const target = legacyAliases[normalize(data.Specialist)] || data.Specialist;
    const [master] = await pool.query('SELECT SpecialityID,SpecialityName FROM DoctorSpecialityMaster WHERE IsActive=1');
    const match = master.find(row => normalize(row.SpecialityName) === normalize(target));
    return { SpecialityID: match?.SpecialityID ?? null };
  },
  async listActive() {
    const [rows] = await pool.query(`SELECT SpecialityID,SpecialityName FROM DoctorSpecialityMaster
      WHERE IsActive=1 ORDER BY SpecialityName ASC,SpecialityID ASC`);
    return rows;
  },
  async createAppointment(data) {
    let connection;
    try {
      connection = await pool.getConnection();
      await connection.beginTransaction();
      const ready = await schemaAvailable(connection);
      const hasID = Object.prototype.hasOwnProperty.call(data, 'SpecialityID');
      let specialityID = null;
      let specialist = data.Specialist == null ? '' : data.Specialist;
      if (typeof specialist !== 'string' || specialist.length > 150) fail('Use a valid specialty.');
      if (hasID) {
        if (typeof data.SpecialityID !== 'number' || !Number.isSafeInteger(data.SpecialityID) || data.SpecialityID < 1 || data.SpecialityID > 2147483647)
          fail('Please select a valid specialist type.');
        if (!ready) fail('Specialty selection saving is not available yet. Nothing was saved.', 503);
        const [rows] = await connection.query(`SELECT SpecialityID,SpecialityName FROM DoctorSpecialityMaster
          WHERE SpecialityID=? AND IsActive=1 FOR SHARE`, [data.SpecialityID]);
        if (rows.length !== 1) fail('That specialist type is no longer available. Please select another.');
        specialityID = rows[0].SpecialityID;
        specialist = rows[0].SpecialityName;
      } else if (ready && specialist.trim()) {
        // Older installed apps still submit text. Link a reviewed active match,
        // preserving their original text; unknown legacy text stays compatible.
        const target = legacyAliases[normalize(specialist)] || specialist;
        const [rows] = await connection.query(`SELECT SpecialityID,SpecialityName FROM DoctorSpecialityMaster
          WHERE IsActive=1 FOR SHARE`);
        const match = rows.find(row => normalize(row.SpecialityName) === normalize(target));
        if (match) specialityID = match.SpecialityID;
      }
      const [rows] = await connection.query('CALL USP_AddDoctorAppointment(?,?,?,?,?,?,?,?,?,?)', [
        data.PatronId, data.AppointmentDate, data.AppointmentTime, data.DoctorName,
        specialist, data.HospitalName, data.Address, data.PhoneNumber,
        data.AppointmentDescription, data.CreatedBy,
      ]);
      const result = rows[0][0];
      if (ready) {
        const [updated] = await connection.query('UPDATE DoctorAppointment SET SpecialityID=? WHERE DoctorAppointmentId=?',
          [specialityID, result.DoctorAppointmentId]);
        if (updated.affectedRows !== 1) throw new Error('Appointment specialty link was not saved');
      }
      await connection.commit();
      return result;
    } catch (error) {
      if (connection) await connection.rollback().catch(() => {});
      if (error.status) throw error;
      fail('Appointment save could not be confirmed. Refresh appointments before retrying.', 503);
    } finally { if (connection) connection.release(); }
  },
  async decorateAppointments(appointments) {
    if (!appointments.length || !await schemaAvailable(pool)) return appointments;
    const ids = appointments.map(row => row.DoctorAppointmentId);
    const [links] = await pool.query(`SELECT A.DoctorAppointmentId,A.SpecialityID,M.SpecialityName
      FROM DoctorAppointment A LEFT JOIN DoctorSpecialityMaster M ON M.SpecialityID=A.SpecialityID
      WHERE A.DoctorAppointmentId IN (${ids.map(() => '?').join(',')})`, ids);
    const byID = new Map(links.map(row => [String(row.DoctorAppointmentId), row]));
    return appointments.map(row => {
      const link = byID.get(String(row.DoctorAppointmentId));
      return { ...row, SpecialityID: link?.SpecialityID ?? null, Specialist: link?.SpecialityName || row.Specialist };
    });
  },
});
module.exports = { createDoctorSpecialityService, schemaAvailable, legacyAliases, normalize };
