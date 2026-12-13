-- Feedback submissions are append-only; no appointment or legacy feedback is rewritten.
-- Apply record_metadata first, then this migration, before the corresponding API.
-- Retained with its parent appointment; the report's latest-three limit is not a deletion rule.
CREATE TABLE IF NOT EXISTS DoctorAppointmentFeedback (
  FeedbackId BIGINT NOT NULL AUTO_INCREMENT,
  DoctorAppointmentId BIGINT NOT NULL,
  Feedback VARCHAR(500) NOT NULL,
  EnteredBy BIGINT NULL,
  EnteredAtUTC DATETIME(3) NULL,
  IsLegacy BOOLEAN NOT NULL DEFAULT FALSE,
  PRIMARY KEY (FeedbackId),
  KEY IX_DoctorFeedback_AppointmentDate (DoctorAppointmentId, EnteredAtUTC, FeedbackId),
  CONSTRAINT FK_DoctorFeedback_Appointment FOREIGN KEY (DoctorAppointmentId)
    REFERENCES DoctorAppointment (DoctorAppointmentId) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
