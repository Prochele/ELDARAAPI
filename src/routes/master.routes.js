// src/routes/master.routes.js

const express = require('express');
const router = express.Router();

const masterController = require('../controllers/master.controller');
const authenticateSession = require('../middlewares/session.middleware');

router.get('/medicine-types', authenticateSession, masterController.getMedicineTypes);

router.get('/medicine-schedules-types', authenticateSession, masterController.getMedicineSchedulesTypes);

router.get('/intake-types', authenticateSession, masterController.getIntakeTypes);

router.get('/doctor-specialities', (req, res, next) => authenticateSession(req, res, error => {
  if (error) return res.set('Cache-Control', 'no-store').status(503)
    .json({ success: false, message: 'Unable to load specialist types. Please retry.' });
  next();
}), masterController.getDoctorSpecialities);

module.exports = router;
