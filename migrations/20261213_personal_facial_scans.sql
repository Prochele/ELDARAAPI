-- Additive personal experimental-estimate history; never stores camera media.
CREATE TABLE IF NOT EXISTS FacialScanResult (
  ID BIGINT AUTO_INCREMENT PRIMARY KEY,
  UserID BIGINT NOT NULL,
  ClientID VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  PulseRateBpm SMALLINT NULL,
  BreathingRatePerMinute SMALLINT NULL,
  HrvMilliseconds DOUBLE NULL,
  RelaxationIndicator ENUM('Relaxed pattern','Balanced pattern','Elevated pattern') NULL,
  SignalQuality ENUM('Good','Fair') NOT NULL,
  QualityScorePercent TINYINT NOT NULL,
  AlgorithmVersion VARCHAR(64) NOT NULL,
  ScanCompletedAtUTC DATETIME(3) NOT NULL,
  RecordedAtUTC DATETIME(3) NOT NULL,
  UNIQUE KEY uq_facial_scan_request (UserID,ClientID),
  KEY ix_facial_scan_history (UserID,RecordedAtUTC,ID),
  CONSTRAINT facial_scan_owner FOREIGN KEY (UserID) REFERENCES UserMaster(UserID),
  CONSTRAINT facial_scan_pulse CHECK (PulseRateBpm IS NULL OR PulseRateBpm BETWEEN 42 AND 180),
  CONSTRAINT facial_scan_breathing CHECK (BreathingRatePerMinute IS NULL OR BreathingRatePerMinute BETWEEN 8 AND 28),
  CONSTRAINT facial_scan_hrv CHECK (HrvMilliseconds IS NULL OR HrvMilliseconds BETWEEN 5 AND 120),
  CONSTRAINT facial_scan_quality CHECK (
    (SignalQuality='Good' AND QualityScorePercent BETWEEN 70 AND 100) OR
    (SignalQuality='Fair' AND QualityScorePercent BETWEEN 45 AND 69)
  )
) ENGINE=InnoDB;
