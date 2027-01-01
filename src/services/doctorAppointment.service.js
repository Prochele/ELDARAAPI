const repo = require('../repositories/doctorAppointment.repository');

exports.addDoctorAppointment = async (body, user) => {

    if (!body.PatronId) {
        throw new Error('PatronId is required');
    }

    body.CreatedBy = user.UserID;

    return await repo.addDoctorAppointment(body);
};

exports.getDoctorAppointments = async (PatronId) => {

    if (!PatronId) {
        throw new Error('PatronId is required');
    }

    return await repo.getDoctorAppointments(PatronId);
};

exports.addFeedback = async (body, user) => {
    if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some(key => !['DoctorAppointmentId','Feedback'].includes(key))) {
        const error = new Error('Only appointment and feedback text can be submitted.'); error.status = 400; throw error;
    }
    return repo.addFeedback(body.DoctorAppointmentId, body.Feedback, user?.UserID);
};

exports.deleteDoctorAppointment = async (DoctorAppointmentId) => {

    if (!DoctorAppointmentId) {
        throw new Error('DoctorAppointmentId is required');
    }

    return await repo.deleteDoctorAppointment(DoctorAppointmentId);
};
