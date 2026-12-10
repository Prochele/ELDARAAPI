-- Additive notification state only. Existing reports/accounts/routines are unchanged.
-- Reports remain authoritative; the worker discovers committed reports independently.
CREATE TABLE IF NOT EXISTS CareReportEmailOutbox (
  ReportID BIGINT NOT NULL PRIMARY KEY,
  Attempts INT UNSIGNED NOT NULL DEFAULT 0,
  NextAttemptAt DATETIME NOT NULL,
  LeaseToken CHAR(36) NULL,
  LeaseUntil DATETIME NULL,
  SentAt DATETIME NULL,
  ProviderMessageID VARCHAR(200) NULL,
  LastErrorCode VARCHAR(80) NULL,
  INDEX ix_care_report_email_due (SentAt, NextAttemptAt),
  CONSTRAINT fk_care_report_email_report FOREIGN KEY (ReportID)
    REFERENCES CareReport(ID) ON DELETE CASCADE
) ENGINE=InnoDB;
