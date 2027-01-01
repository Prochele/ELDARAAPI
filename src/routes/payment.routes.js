const express = require('express');
const router = express.Router();

const paymentController = require('../controllers/payment.controller');
const authenticate = require('../middlewares/session.middleware');
const authenticateIfSupplied = (req, res, next) => req.headers.authorization ? authenticate(req, res, next) : next();

router.post('/order', authenticateIfSupplied, paymentController.createOrder);
router.post('/premium/order', authenticateIfSupplied, paymentController.createPremiumOrder);
router.post('/verify', paymentController.verifyPayment);
router.post('/failure', paymentController.recordPaymentFailure);

module.exports = router;
