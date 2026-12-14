// All history reads are scoped through the appointment's subject and status.
// No new doctor identity/selection UI. Matching is deliberately conservative.
const query = async (db, sql, args = []) => (await db.query({sql, dateStrings:true}, args))[0];
const historyAvailable = async db => (await query(db, `SELECT TABLE_NAME FROM information_schema.TABLES
  WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='DoctorAppointmentFeedback'`)).length === 1;
const normalize = column => `LOWER(REGEXP_REPLACE(TRIM(COALESCE(A.${column},'')), '[[:space:]]+', ' '))`;
const doctorKey = hasSpecialities => `CASE WHEN TRIM(COALESCE(A.DoctorName,''))='' OR
  (TRIM(COALESCE(A.HospitalName,''))='' AND TRIM(COALESCE(A.Address,''))='' AND TRIM(COALESCE(A.PhoneNumber,''))='')
  THEN CONCAT('appointment:',A.DoctorAppointmentId)
  ELSE SHA2(CAST(JSON_ARRAY(${normalize('DoctorName')},${hasSpecialities
    ? `CASE WHEN A.SpecialityID IS NOT NULL THEN CONCAT('speciality:',A.SpecialityID) ELSE CONCAT('legacy:',${normalize('Specialist')}) END`
    : normalize('Specialist')},${['HospitalName','Address'].map(normalize).join(',')},
    REGEXP_REPLACE(COALESCE(A.PhoneNumber,''),'[^0-9]','')) AS CHAR),256) END`;
const legacyTime = 'COALESCE(A.FeedbackUpdatedAtUTC,A.FeedbackEnteredAtUTC)';
const legacyAuthor = 'CASE WHEN A.FeedbackUpdatedAtUTC IS NOT NULL THEN A.FeedbackUpdatedBy ELSE A.FeedbackEnteredBy END';

// At most three per matching doctor, across appointments, for this subject only.
// Legacy values without dates are explicitly unknown and rank after dated entries.
const recentFeedbackSQL = (hasDates, hasSpecialities = false) => `WITH FeedbackEntries AS (
  SELECT F.FeedbackId,F.Feedback,F.EnteredBy,F.EnteredAtUTC,F.IsLegacy,
    A.DoctorAppointmentId,A.AppointmentDate,A.AppointmentTime,A.DoctorName,${hasSpecialities?'COALESCE(SP.SpecialityName,A.Specialist) Specialist':'A.Specialist'},A.HospitalName,A.Address,A.PhoneNumber,
    A.AppointmentDescription,S.StatusName,${doctorKey(hasSpecialities)} DoctorKey
    FROM DoctorAppointment A JOIN DoctorAppointmentFeedback F ON F.DoctorAppointmentId=A.DoctorAppointmentId
    ${hasSpecialities?'LEFT JOIN DoctorSpecialityMaster SP ON SP.SpecialityID=A.SpecialityID':''}
    JOIN AppointmentStatusMaster S ON S.StatusId=A.StatusId
    WHERE A.PatronId=? AND S.StatusName<>'Deleted' AND (F.EnteredAtUTC IS NULL OR F.EnteredAtUTC<=?)
  UNION ALL
  SELECT 0,A.Feedback,${hasDates?legacyAuthor:'NULL'},${hasDates?legacyTime:'NULL'},1,
    A.DoctorAppointmentId,A.AppointmentDate,A.AppointmentTime,A.DoctorName,${hasSpecialities?'COALESCE(SP.SpecialityName,A.Specialist) Specialist':'A.Specialist'},A.HospitalName,A.Address,A.PhoneNumber,
    A.AppointmentDescription,S.StatusName,${doctorKey(hasSpecialities)}
    FROM DoctorAppointment A JOIN AppointmentStatusMaster S ON S.StatusId=A.StatusId
    ${hasSpecialities?'LEFT JOIN DoctorSpecialityMaster SP ON SP.SpecialityID=A.SpecialityID':''}
    WHERE A.PatronId=? AND S.StatusName<>'Deleted' AND A.Feedback IS NOT NULL AND TRIM(A.Feedback)<>''
    AND NOT EXISTS(SELECT 1 FROM DoctorAppointmentFeedback F WHERE F.DoctorAppointmentId=A.DoctorAppointmentId)
    ${hasDates?`AND (${legacyTime} IS NULL OR ${legacyTime}<=?)`:''}
), Ranked AS (
  SELECT F.*,ROW_NUMBER() OVER(PARTITION BY DoctorKey ORDER BY EnteredAtUTC DESC,FeedbackId DESC,
    AppointmentDate DESC,AppointmentTime DESC,DoctorAppointmentId DESC) FeedbackRank FROM FeedbackEntries F
)
SELECT R.*,NULLIF(TRIM(CONCAT_WS(' ',U.FirstName,U.LastName)),'') EnteredByName
  FROM Ranked R LEFT JOIN UserMaster U ON U.UserID=R.EnteredBy WHERE FeedbackRank<=3
  ORDER BY R.EnteredAtUTC DESC,R.FeedbackId DESC,R.AppointmentDate DESC,R.AppointmentTime DESC,R.DoctorAppointmentId DESC LIMIT 1001`;

module.exports={historyAvailable,recentFeedbackSQL};
