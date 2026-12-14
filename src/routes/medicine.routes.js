// src/routes/medicine.routes.js

const express = require('express');
const router = express.Router();

const medicineController = require('../controllers/medicine.controller');
const authenticateSession = require('../middlewares/session.middleware');
const {guard,resource}=require('../middlewares/careAccess.middleware');

// Same existing medicine-person access; return only doctor selection fields.
router.get('/doctors/:patronId', authenticateSession, guard(r=>r.params.patronId), async (req,res,next) => {
  try {
    const service = require('../services/medicineDoctor.service').createMedicineDoctorService({ pool: require('../config/db') });
    return require('../utils/response.util').successResponse(res, 'Doctors loaded', await service.list(req.params.patronId));
  } catch (error) {
    if (error.status) return next(error);
    return res.status(503).json({ success:false, message:'Unable to load doctors. Please retry.' });
  }
});

router.post(
  '/schedule',
  authenticateSession,
  guard(r=>r.body.patronId),
  medicineController.addMedicineSchedule
);

router.post(
  '/log-status',
  authenticateSession,
  // Self intake remains available. Retained family records are view-only.
  guard(resource('MedicineSchedule','ScheduleId',r=>r.body.scheduleId)),
  medicineController.logMedicineStatus
);
module.exports = router;
