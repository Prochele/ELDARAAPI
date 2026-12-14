-- Optional current prescription image per appointment. No existing records changed.
CREATE TABLE IF NOT EXISTS DoctorPrescription (
 DoctorAppointmentId BIGINT NOT NULL,
 PatronId BIGINT NOT NULL,
 Version INT UNSIGNED NOT NULL,
 ImageKey VARCHAR(255) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 ThumbnailKey VARCHAR(255) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 ImageBytes INT UNSIGNED NOT NULL,
 ThumbnailBytes INT UNSIGNED NOT NULL,
 UploadRequestId CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 RequestDigest CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 UploadedBy BIGINT NOT NULL,
 UploadedAtUTC DATETIME(3) NOT NULL,
 PRIMARY KEY (DoctorAppointmentId),
 KEY IX_DoctorPrescription_Patron (PatronId,DoctorAppointmentId),
 CONSTRAINT FK_DoctorPrescription_Appointment FOREIGN KEY (DoctorAppointmentId)
  REFERENCES DoctorAppointment(DoctorAppointmentId) ON DELETE RESTRICT ON UPDATE RESTRICT,
 CONSTRAINT CK_DoctorPrescription_ImageBytes CHECK (ImageBytes>0 AND ImageBytes<1000000),
 CONSTRAINT CK_DoctorPrescription_ThumbnailBytes CHECK (ThumbnailBytes>0 AND ThumbnailBytes<100000)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- Only object keys awaiting removal; this is not an image/history store.
CREATE TABLE IF NOT EXISTS DoctorPrescriptionCleanup (
 ObjectKey VARCHAR(255) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 NextAttemptAtUTC DATETIME(3) NOT NULL,
 Attempts INT UNSIGNED NOT NULL DEFAULT 0,
 PRIMARY KEY (ObjectKey),
 KEY IX_DoctorPrescriptionCleanup_Due (NextAttemptAtUTC)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
