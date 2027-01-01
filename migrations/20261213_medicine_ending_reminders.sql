-- Task 7 only. No medicine records, procedures or existing reminder jobs are changed.
-- The preference table already belongs to the existing medicine notification API.
CREATE TABLE IF NOT EXISTS UserNotificationPreferences (
  UserID BIGINT NOT NULL PRIMARY KEY,
  MedicineReminderNotificationsEnabled BOOLEAN NOT NULL DEFAULT TRUE,
  CreatedOn DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UpdatedOn DATETIME,
  FOREIGN KEY (UserID) REFERENCES UserMaster(UserID)
) ENGINE=InnoDB;

-- Explicit support is tied to the same user, token and session as schedule registration.
-- Separate from existing tables so old clients and old payloads remain unchanged.
CREATE TABLE IF NOT EXISTS MedicineEndingReminderDevices (
  DeviceUUID VARCHAR(100) NOT NULL PRIMARY KEY,
  UserID BIGINT NOT NULL,
  PushTokenHash CHAR(64) NOT NULL,
  SessionTokenHash CHAR(64) NOT NULL,
  UpdatedOn DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX IX_MedicineEndingDevices_User (UserID)
) ENGINE=InnoDB;

-- Delivery claims reuse MorningReminderDeliveries with ReminderType='MEDICINE_ENDING'.
-- Its existing unique key deduplicates medicine / alert date / recipient / device.
