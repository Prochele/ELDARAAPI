-- Medicine doctor selections and specialty snapshots only.
-- Existing dates, doses, intake logs, alarm flags and stored procedures are unchanged.
-- Legacy mapping is an owner-approved administrative assignment, not proof of prescription.
SET @eldara_schema = DATABASE();
SET @eldara_ddl = IF(EXISTS(SELECT 1 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=@eldara_schema AND TABLE_NAME='MedicineMaster' AND COLUMN_NAME='DoctorAppointmentId'), 'SELECT 1', 'ALTER TABLE MedicineMaster ADD COLUMN DoctorAppointmentId BIGINT NULL, ADD COLUMN SpecialityID INT NULL, ADD COLUMN DoctorSelectionSource VARCHAR(32) NOT NULL DEFAULT ''not_recorded'', ADD KEY IX_MedicineMaster_DoctorAppointment (DoctorAppointmentId), ADD KEY IX_MedicineMaster_Speciality (SpecialityID), ADD CONSTRAINT FK_MedicineMaster_DoctorAppointment FOREIGN KEY (DoctorAppointmentId) REFERENCES DoctorAppointment(DoctorAppointmentId) ON DELETE RESTRICT ON UPDATE RESTRICT, ADD CONSTRAINT FK_MedicineMaster_Speciality FOREIGN KEY (SpecialityID) REFERENCES DoctorSpecialityMaster(SpecialityID) ON DELETE RESTRICT ON UPDATE RESTRICT');
PREPARE eldara_stmt FROM @eldara_ddl;
EXECUTE eldara_stmt;
DEALLOCATE PREPARE eldara_stmt;
SET @eldara_ddl = IF(EXISTS(SELECT 1 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=@eldara_schema AND TABLE_NAME='MedicineSchedule' AND COLUMN_NAME='SpecialityID'), 'SELECT 1', 'ALTER TABLE MedicineSchedule ADD COLUMN SpecialityID INT NULL, ADD KEY IX_MedicineSchedule_Speciality (SpecialityID), ADD CONSTRAINT FK_MedicineSchedule_Speciality FOREIGN KEY (SpecialityID) REFERENCES DoctorSpecialityMaster(SpecialityID) ON DELETE RESTRICT ON UPDATE RESTRICT');
PREPARE eldara_stmt FROM @eldara_ddl;
EXECUTE eldara_stmt;
DEALLOCATE PREPARE eldara_stmt;

START TRANSACTION;
-- Latest means appointment date, then appointment time, then appointment ID DESC.
-- Include existing deleted medicine rows too; exclude deleted appointments.
UPDATE MedicineMaster M
LEFT JOIN (
 SELECT R.PatronId,R.DoctorAppointmentId,R.SpecialityID FROM (
  SELECT A.PatronId,A.DoctorAppointmentId,A.SpecialityID,
   ROW_NUMBER() OVER(PARTITION BY A.PatronId ORDER BY A.AppointmentDate DESC,A.AppointmentTime DESC,A.DoctorAppointmentId DESC) rn
  FROM DoctorAppointment A JOIN AppointmentStatusMaster S ON S.StatusId=A.StatusId
  WHERE S.StatusName<>'Deleted'
 ) R WHERE R.rn=1
) D ON D.PatronId=M.PatronId
SET M.DoctorAppointmentId=D.DoctorAppointmentId,
 M.SpecialityID=COALESCE(D.SpecialityID,1),
 M.DoctorSelectionSource=CASE WHEN D.DoctorAppointmentId IS NULL THEN 'legacy_default' ELSE 'legacy_appointment' END
WHERE M.DoctorSelectionSource='not_recorded' AND M.SpecialityID IS NULL AND M.DoctorAppointmentId IS NULL;
UPDATE MedicineSchedule S JOIN MedicineMaster M ON M.MedicineId=S.MedicineId AND M.PatronId=S.PatronId
SET S.SpecialityID=M.SpecialityID
WHERE S.SpecialityID IS NULL AND M.DoctorSelectionSource IN ('legacy_default','legacy_appointment');
COMMIT;
