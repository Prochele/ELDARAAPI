-- Additive personal measurement history. Does not alter existing care tables.
CREATE TABLE IF NOT EXISTS BMIMeasurement (
  ID BIGINT AUTO_INCREMENT PRIMARY KEY,
  UserID BIGINT NOT NULL,
  ClientID VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  HeightCm DECIMAL(5,2) NOT NULL,
  WeightKg DECIMAL(6,2) NOT NULL,
  BMI DOUBLE NOT NULL,
  RecordedAtUTC DATETIME(3) NOT NULL,
  UNIQUE KEY uq_bmi_request (UserID,ClientID),
  KEY ix_bmi_history (UserID,RecordedAtUTC,ID),
  CONSTRAINT bmi_height CHECK (HeightCm BETWEEN 30 AND 300),
  CONSTRAINT bmi_weight CHECK (WeightKg BETWEEN 0.5 AND 700),
  CONSTRAINT bmi_positive CHECK (BMI > 0),
  CONSTRAINT bmi_owner FOREIGN KEY (UserID) REFERENCES UserMaster(UserID)
) ENGINE=InnoDB;
