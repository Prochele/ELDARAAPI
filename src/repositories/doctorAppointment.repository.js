const db = require('../config/db');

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

    return rows[0];
};

exports.addFeedback = async (DoctorAppointmentId, Feedback) => {
    const [rows] = await require('../privacy/retainedVersion').retainedVersion(db,{table:'DoctorAppointment',where:'DoctorAppointmentId=?',args:[DoctorAppointmentId],
        mutate:connection=>connection.query('CALL USP_AddDoctorAppointmentFeedback(?,?)',[DoctorAppointmentId,Feedback])});

    return rows[0][0];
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
