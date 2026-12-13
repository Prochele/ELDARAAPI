const db = require('../config/db');
const { createRecordMetadataService, utcISO } = require('../services/recordMetadata.service');
const metadata = createRecordMetadataService({pool:db});

exports.addDoctorAppointment = async (data) => {
    const {
        PatronId,
        AppointmentDate,
        AppointmentTime,
        DoctorName,
        Specialist,
        HospitalName,
        Address,
        PhoneNumber,
        AppointmentDescription,
        CreatedBy
    } = data;

    const [rows] = await db.query(
        `CALL USP_AddDoctorAppointment(?,?,?,?,?,?,?,?,?,?)`,
        [
            PatronId,
            AppointmentDate,
            AppointmentTime,
            DoctorName,
            Specialist,
            HospitalName,
            Address,
            PhoneNumber,
            AppointmentDescription,
            CreatedBy
        ]
    );

    return rows[0][0];
};

exports.getDoctorAppointments = async (PatronId) => {
    const [rows] = await db.query(
        `CALL USP_GetDoctorAppointments(?)`,
        [PatronId]
    );

    const details = await metadata.feedbackDetails(rows[0].map(row => row.DoctorAppointmentId), PatronId);
    return rows[0].map(row => {
        const detail = details.find(item => Number(item.DoctorAppointmentId) === Number(row.DoctorAppointmentId));
        return {...row,...detail,FeedbackEnteredAtUTC:utcISO(detail?.FeedbackEnteredAtUTC),FeedbackUpdatedAtUTC:utcISO(detail?.FeedbackUpdatedAtUTC)};
    });
};

exports.addFeedback = async (DoctorAppointmentId, Feedback, actor) => {
    return require('../privacy/retainedVersion').retainedVersion(db,{table:'DoctorAppointment',where:'DoctorAppointmentId=?',args:[DoctorAppointmentId],
        mutate:connection=>metadata.feedback(DoctorAppointmentId,Feedback,actor,connection)});
};

exports.getDoctorAppointmentById = async (DoctorAppointmentId) => {
    const [rows] = await db.query(
        `SELECT
            DoctorAppointmentId,
            AppointmentDate,
            AppointmentTime
        FROM DoctorAppointment
        WHERE DoctorAppointmentId = ?
        LIMIT 1`,
        [DoctorAppointmentId]
    );

    return rows[0] || null;
};

exports.deleteDoctorAppointment = async (DoctorAppointmentId) => {
    const [rows] = await require('../privacy/restrictedRetention').journalPatch(db,{table:'DoctorAppointment',where:'DoctorAppointmentId=?',args:[DoctorAppointmentId],
        mutate:connection=>connection.query('CALL USP_DeleteDoctorAppointment(?)',[DoctorAppointmentId])});

    return rows[0][0];
};
