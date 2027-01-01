-- Additive ID-based specialty selection and reviewed legacy links.
-- Original Specialist text, appointment details and feedback remain intact.
INSERT INTO DoctorSpecialityMaster (SpecialityName)
SELECT 'Dentistry' WHERE NOT EXISTS (
  SELECT 1 FROM DoctorSpecialityMaster WHERE SpecialityName='Dentistry'
);

SET @speciality_ddl = IF(
  (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE()
    AND TABLE_NAME='DoctorAppointment' AND COLUMN_NAME='SpecialityID')=0,
  'ALTER TABLE DoctorAppointment ADD COLUMN SpecialityID INT NULL AFTER Specialist', 'SELECT 1');
PREPARE speciality_stmt FROM @speciality_ddl;
EXECUTE speciality_stmt;
DEALLOCATE PREPARE speciality_stmt;

SET @speciality_ddl = IF(
  (SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE()
    AND TABLE_NAME='DoctorAppointment' AND INDEX_NAME='IX_DoctorAppointment_SpecialityID')=0,
  'ALTER TABLE DoctorAppointment ADD INDEX IX_DoctorAppointment_SpecialityID (SpecialityID)', 'SELECT 1');
PREPARE speciality_stmt FROM @speciality_ddl;
EXECUTE speciality_stmt;
DEALLOCATE PREPARE speciality_stmt;

SET @speciality_ddl = IF(
  (SELECT COUNT(*) FROM information_schema.REFERENTIAL_CONSTRAINTS WHERE CONSTRAINT_SCHEMA=DATABASE()
    AND TABLE_NAME='DoctorAppointment' AND CONSTRAINT_NAME='FK_DoctorAppointment_SpecialityMaster')=0,
  'ALTER TABLE DoctorAppointment ADD CONSTRAINT FK_DoctorAppointment_SpecialityMaster FOREIGN KEY (SpecialityID) REFERENCES DoctorSpecialityMaster (SpecialityID) ON DELETE RESTRICT ON UPDATE RESTRICT', 'SELECT 1');
PREPARE speciality_stmt FROM @speciality_ddl;
EXECUTE speciality_stmt;
DEALLOCATE PREPARE speciality_stmt;

START TRANSACTION;

-- Exact master-name matches, including case/whitespace normalization.
UPDATE DoctorAppointment A JOIN DoctorSpecialityMaster M
  ON LOWER(REGEXP_REPLACE(TRIM(A.Specialist),'[[:space:]]+',' ')) = LOWER(M.SpecialityName)
SET A.SpecialityID=M.SpecialityID
WHERE A.SpecialityID IS NULL;

-- Explicitly reviewed aliases. No fuzzy or clinical inference.
UPDATE DoctorAppointment A
JOIN (
  SELECT 'cardio' AS LegacyLabel, 'Cardiology' AS SpecialityName
  UNION ALL SELECT 'cardiologist', 'Cardiology'
  UNION ALL SELECT 'general', 'General Medicine'
  UNION ALL SELECT 'gp', 'General Medicine'
  UNION ALL SELECT 'ent', 'ENT (Otorhinolaryngology)'
  UNION ALL SELECT 'eye', 'Ophthalmology'
  UNION ALL SELECT 'gastroenterologist', 'Gastroenterology'
  UNION ALL SELECT 'neurologist', 'Neurology'
  UNION ALL SELECT 'ortho', 'Orthopaedics'
  UNION ALL SELECT 'dentist', 'Dentistry'
) L ON LOWER(REGEXP_REPLACE(TRIM(A.Specialist),'[[:space:]]+',' '))=L.LegacyLabel
JOIN DoctorSpecialityMaster M ON M.SpecialityName=L.SpecialityName
SET A.SpecialityID=M.SpecialityID
WHERE A.SpecialityID IS NULL;

-- Owner explicitly requested any ID for the existing "Sukllukku" entry.
-- General Medicine is a manual fallback, not an inferred specialty.
-- Keep the original text so this assignment can be reviewed later.
UPDATE DoctorAppointment A JOIN DoctorSpecialityMaster M ON M.SpecialityName='General Medicine'
SET A.SpecialityID=M.SpecialityID
WHERE A.SpecialityID IS NULL AND LOWER(TRIM(A.Specialist))='sukllukku';

COMMIT;
