-- Index only: retention is enforced by the facial-scan API and cleanup worker.
-- Apply once; deployment must first check information_schema.STATISTICS.
ALTER TABLE FacialScanResult ADD INDEX ix_facial_scan_expiry (ScanCompletedAtUTC,ID);
