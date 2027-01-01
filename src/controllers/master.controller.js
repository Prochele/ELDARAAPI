// src/controllers/master.controller.js

const masterService = require('../services/master.service');
const { successResponse } = require('../utils/response.util');

const getMedicineTypes = async (req, res, next) => {
  try {
    const result = await masterService.getMedicineTypes();
    return successResponse(res, 'Medicine types fetched', result);
  } catch (error) {
    next(error);
  }
};

const getMedicineSchedulesTypes = async (req, res, next) => {
  try {
    const result = await masterService.getMedicineSchedulesTypes();
    return successResponse(res, 'Medicine schedules types fetched', result);
  } catch (error) {
    next(error);
  }
};

const getIntakeTypes = async (req, res, next) => {
  try {
    const result = await masterService.getIntakeTypes();
    return successResponse(res, 'Intake types fetched', result);
  } catch (error) {
    next(error);
  }
};

const getDoctorSpecialities = async (req, res) => {
  try {
    const data = await require('../services/doctorSpeciality.service')
      .createDoctorSpecialityService({ pool: require('../config/db') }).listActive();
    return res.set('Cache-Control', 'no-store').status(200).json({ success: true, message: 'Doctor specialties fetched', data });
  } catch {
    return res.set('Cache-Control', 'no-store').status(503).json({ success: false, message: 'Unable to load specialist types. Please retry.' });
  }
};

module.exports = {
  getMedicineTypes,
  getMedicineSchedulesTypes,
  getIntakeTypes,
  getDoctorSpecialities,
};
