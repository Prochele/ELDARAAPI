const medicineScheduleService = require('../services/medicineSchedule.service');

const getMedicineSchedule = async (req, res) => {
  try {
    const patronId = req.params.patronId;

    const result = await medicineScheduleService.getMedicineSchedule(patronId);

    return res.json({
      success: 1,
      data: result
    });

  } catch (error) {
    require('../utils/logger.util').error('Medicine schedule lookup failed', require('../utils/logger.util').safeError(error));
    return res.status(500).json({
      success: 0,
      message: 'Unable to load medicine schedules. Please try again.'
    });
  }
};

const deleteMedicine = async (req, res) => {
  try {
    const medicineId = req.params.medicineId;
    const userId = req.user?.userId;

    await medicineScheduleService.deleteMedicine(medicineId, userId);

    return res.json({
      success: 1,
      message: 'Future medicine schedules deleted successfully'
    });

  } catch (error) {
    require('../utils/logger.util').error('Medicine deletion failed', require('../utils/logger.util').safeError(error));
    return res.status(500).json({
      success: 0,
      message: 'Unable to delete medicine schedules. Please try again.'
    });
  }
};

module.exports = {
  getMedicineSchedule,
  deleteMedicine
};
