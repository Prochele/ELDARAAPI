const express = require("express");
const router = express.Router();

const accountController = require("../controllers/account.controller");
const sessionMiddleware = require("../middlewares/session.middleware");

router.get("/profile", sessionMiddleware, accountController.getProfile);
router.post("/email", sessionMiddleware, accountController.updateEmail);
router.post("/phone", sessionMiddleware, accountController.updatePhone);
router.post("/plan", sessionMiddleware, accountController.updatePlan);
router.post("/plan/resume", sessionMiddleware, async (req, res, next) => {
  try {
    const id = Number(req.body.planId);
    if (!Number.isSafeInteger(id) || id <= 0)
      return res
        .status(400)
        .json({ success: false, message: "Select a valid paid plan." });
    const result = await require("../billing/planChanges").resumePaidAccess(
      require("../config/db"),
      req.user.UserID,
      id,
    );
    res.json({ success: true, message: result.Message, data: result });
  } catch (error) {
    next(error);
  }
});
router.post("/remove", sessionMiddleware, accountController.removeAccount);

module.exports = router;
