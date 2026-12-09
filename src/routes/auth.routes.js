const express = require('express');
const router = express.Router();

const authController = require('../controllers/auth.controller');
const validate = require('../middlewares/validate.middleware');
const { authenticateSchema } = require('../constants/auth.validation');
const { validateLoginPhone } = require('../middlewares/loginMobile.middleware');
const { authRateLimiter } = require('../middlewares/rateLimit.middleware');


/**
 * POST /api/auth/login
 */

router.post('/login/generate-otp', validateLoginPhone(r => r.body?.mobileNumber), authController.generateLoginOtp);
router.post('/login/verify-otp', validateLoginPhone(r => r.body?.mobileNumber), authController.verifyLoginOtp);
router.get('/login/complete', validateLoginPhone(r => r.query?.mobileNumber), authController.completeLoginOtp);
router.post(
  '/login',
  authRateLimiter,
  validateLoginPhone(r => r.body?.identifier),
  validate(authenticateSchema),
  authController.authenticateUser
);

module.exports = router;
