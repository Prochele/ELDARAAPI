const otpService = require('../services/otp.service');
const { successResponse } = require('../utils/response.util');

exports.generateOtp = async (req, res, next) => {
  try {
    const result = await otpService.generateOtp(req.body);
    return successResponse(res, result);
  } catch (err) {
    return res.status(400).json({
      success: false,
      message: err.message || 'Unable to send OTP',
      data: null,
    });
  }
};

exports.verifyOtp = async (req, res, next) => {
  try {
    const result = await otpService.verifyOtp(req.body);
    // Preserve the existing app's response contract until India billing is activated.
    if (!require('../billing/domain').enabled()) return successResponse(res, result);
    return res.status(Number(result.IsValid) === 1 ? 200 : 400).json({ success: Number(result.IsValid) === 1, message: result.Message, data: result });
  } catch (err) {
    next(err);
  }
};
