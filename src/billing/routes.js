const express = require("express");
const rateLimit = require("express-rate-limit");
const pool = require("../config/db");
const authenticate = require("../middlewares/session.middleware");
const d = require("./domain");
const { createGoogleClient } = require("./google");
const { createBillingRepository } = require("./repository");
const { createBillingService } = require("./service");
const repository = createBillingRepository(pool),
  google = createGoogleClient();
const service = createBillingService({
  repository,
  google,
  plans: require("../repositories/plan.repository"),
});
const router = express.Router();
router.use(
  rateLimit({
    windowMs: 60000,
    limit: 60,
    standardHeaders: true,
    legacyHeaders: false,
  })
);
const handle = (fn) => async (req, res, next) => {
  try {
    res.json({ success: true, data: await fn(req) });
  } catch (e) {
    if (e.status)
      return res.status(e.status).json({ success: false, message: e.message });
    next(e);
  }
};
router.get(
  "/config",
  handle(async () => ({
    enabled: d.enabled(),
    planChangesEnabled: require('./planChanges').enabled(),
    country: "IN",
    duration: "P1M",
    autoRenewal: false,
    products: d.products(),
  }))
);
router.post(
  "/intents",
  (req, res, next) =>
    req.headers.authorization ? authenticate(req, res, next) : next(),
  handle((req) => service.createIntent(req.body, req.user?.UserID))
);
router.post(
  "/restore-play",
  authenticate,
  handle((req) =>
    service.restoreForUser(req.body.purchaseToken, req.user.UserID)
  )
);
router.post(
  "/intents/:id/razorpay",
  handle((req) =>
    service.startRazorpay(
      req.params.id,
      req.body.secret,
      req.body.externalToken
    )
  )
);
router.post(
  "/intents/:id/complete-razorpay",
  handle((req) =>
    service.completeRazorpay(req.params.id, req.body.secret, req.body.paymentId)
  )
);
router.post(
  "/intents/:id/complete-play",
  handle((req) =>
    service.completePlay(req.params.id, req.body.secret, req.body.purchaseToken)
  )
);
router.post(
  "/intents/:id/recover",
  handle((req) =>
    service.recover(req.params.id, req.body.secret, req.body.purchaseToken)
  )
);
router.post(
  "/intents/:id/registration-otp",
  rateLimit({ windowMs: 60000, limit: 3, standardHeaders: true, legacyHeaders: false }),
  handle((req) => service.sendRegistrationRecoveryOtp(
    req.params.id, req.body.secret, req.body.mobileNumber, req.body.emailId
  ))
);
router.post(
  "/intents/:id/registration-otp/verify",
  rateLimit({ windowMs: 60000, limit: 10, standardHeaders: true, legacyHeaders: false }),
  handle((req) => service.verifyRegistrationRecoveryOtp(
    req.params.id, req.body.secret, req.body.mobileNumber, req.body.otp, req.body.emailId
  ))
);
router.post(
  "/intents/:id/registration-recover",
  handle((req) => service.recoverRegistration(
    req.params.id, req.body.secret, req.body.mobileNumber,
    req.body.mobileProof, req.body.purchaseToken, req.body.emailId
  ))
);
module.exports = { router, repository, google, service };
