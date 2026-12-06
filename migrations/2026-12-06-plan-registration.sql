-- Approved registration and plan controls only. Existing account dates remain unchanged.
CREATE TABLE IF NOT EXISTS PrivacyConsent (
  ConsentID CHAR(36) PRIMARY KEY,
  UserID BIGINT NOT NULL,
  SourceKey VARCHAR(100) NOT NULL,
  TermsVersion VARCHAR(40) NOT NULL,
  PrivacyVersion VARCHAR(40) NOT NULL,
  TermsHash CHAR(64) NOT NULL,
  PrivacyHash CHAR(64) NOT NULL,
  Purpose VARCHAR(80) NOT NULL,
  EventType VARCHAR(30) NOT NULL,
  AcceptedAt DATETIME(3) NOT NULL,
  RecordedAt DATETIME(3) NOT NULL,
  UNIQUE KEY uq_privacy_consent_source (UserID,SourceKey),
  KEY ix_privacy_consent_user (UserID,RecordedAt)
);
CREATE TABLE IF NOT EXISTS BillingAccessReset (
  MemberGroupID BIGINT PRIMARY KEY,
  ResetAt DATETIME(3) NOT NULL,
  PreviousPlanID INT NOT NULL,
  PreviousEndDate DATETIME(3) NULL,
  ChangedBy BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS PlanChangeEvent (
  EventID CHAR(36) PRIMARY KEY,
  UserID BIGINT NOT NULL,
  MemberGroupID BIGINT NOT NULL,
  PreviousPlanID INT NOT NULL,
  NewPlanID INT NOT NULL,
  PreviousEndDate DATETIME(3) NULL,
  NoticeVersion VARCHAR(40) NOT NULL,
  ChangedAt DATETIME(3) NOT NULL,
  KEY ix_plan_change_group (MemberGroupID,ChangedAt)
);
-- Prepared only. Does not change any current plan, expiry or historical payment.
-- Old forfeiture records remain unpreserved; review verified purchase evidence
-- before repairing an already affected legacy account.
SET @column_sql=IF(EXISTS(SELECT 1 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='BillingAccessReset' AND COLUMN_NAME='PreservePaidAccess'),'SELECT 1','ALTER TABLE BillingAccessReset ADD COLUMN PreservePaidAccess TINYINT NOT NULL DEFAULT 0');
PREPARE column_stmt FROM @column_sql; EXECUTE column_stmt; DEALLOCATE PREPARE column_stmt;
SET @column_sql=IF(EXISTS(SELECT 1 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='BillingAccessReset' AND COLUMN_NAME='PreviousStartDate'),'SELECT 1','ALTER TABLE BillingAccessReset ADD COLUMN PreviousStartDate DATETIME(3) NULL');
PREPARE column_stmt FROM @column_sql; EXECUTE column_stmt; DEALLOCATE PREPARE column_stmt;
SET @column_sql=IF(EXISTS(SELECT 1 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='BillingAccessReset' AND COLUMN_NAME='ResumedAt'),'SELECT 1','ALTER TABLE BillingAccessReset ADD COLUMN ResumedAt DATETIME(3) NULL');
PREPARE column_stmt FROM @column_sql; EXECUTE column_stmt; DEALLOCATE PREPARE column_stmt;
