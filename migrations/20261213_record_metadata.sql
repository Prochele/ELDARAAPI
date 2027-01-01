-- Task 5 only. Nullable additions; no backfill, no retention or procedure changes.
-- Apply before the corresponding API; older clients may omit measuredAt.
SET @eldara_metadata_ddl = IF(EXISTS(SELECT 1 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='DoctorAppointment' AND COLUMN_NAME='FeedbackEnteredBy'),'SELECT 1','ALTER TABLE `DoctorAppointment` ADD COLUMN `FeedbackEnteredBy` BIGINT NULL');
PREPARE eldara_metadata_stmt FROM @eldara_metadata_ddl;
EXECUTE eldara_metadata_stmt;
DEALLOCATE PREPARE eldara_metadata_stmt;
SET @eldara_metadata_ddl = IF(EXISTS(SELECT 1 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='DoctorAppointment' AND COLUMN_NAME='FeedbackEnteredAtUTC'),'SELECT 1','ALTER TABLE `DoctorAppointment` ADD COLUMN `FeedbackEnteredAtUTC` DATETIME(3) NULL');
PREPARE eldara_metadata_stmt FROM @eldara_metadata_ddl;
EXECUTE eldara_metadata_stmt;
DEALLOCATE PREPARE eldara_metadata_stmt;
SET @eldara_metadata_ddl = IF(EXISTS(SELECT 1 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='DoctorAppointment' AND COLUMN_NAME='FeedbackUpdatedBy'),'SELECT 1','ALTER TABLE `DoctorAppointment` ADD COLUMN `FeedbackUpdatedBy` BIGINT NULL');
PREPARE eldara_metadata_stmt FROM @eldara_metadata_ddl;
EXECUTE eldara_metadata_stmt;
DEALLOCATE PREPARE eldara_metadata_stmt;
SET @eldara_metadata_ddl = IF(EXISTS(SELECT 1 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='DoctorAppointment' AND COLUMN_NAME='FeedbackUpdatedAtUTC'),'SELECT 1','ALTER TABLE `DoctorAppointment` ADD COLUMN `FeedbackUpdatedAtUTC` DATETIME(3) NULL');
PREPARE eldara_metadata_stmt FROM @eldara_metadata_ddl;
EXECUTE eldara_metadata_stmt;
DEALLOCATE PREPARE eldara_metadata_stmt;
SET @eldara_metadata_ddl = IF(EXISTS(SELECT 1 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='Vitals' AND COLUMN_NAME='MeasuredAtUTC'),'SELECT 1','ALTER TABLE `Vitals` ADD COLUMN `MeasuredAtUTC` DATETIME(3) NULL');
PREPARE eldara_metadata_stmt FROM @eldara_metadata_ddl;
EXECUTE eldara_metadata_stmt;
DEALLOCATE PREPARE eldara_metadata_stmt;
