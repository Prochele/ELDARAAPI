const express = require("express");

const patronController = require("../controllers/patron.controller");
const sessionMiddleware = require("../middlewares/session.middleware");

const createPatronRouter = ({
  pool,
  authenticate = sessionMiddleware,
  controller = patronController,
}) => {
  const router = express.Router();
  const ownerOnly = (req, res, next) =>
    req.user.RoleCode === "PTA"
      ? next()
      : res
          .status(403)
          .json({
            success: false,
            message: "Only the account owner can manage active family patrons.",
          });
  router.get("/access", authenticate, async (req, res, next) => {
    try {
      if (!["PTA", "CT"].includes(req.user.RoleCode))
        return res
          .status(403)
          .json({
            success: false,
            message: "Family or assigned-patron access required.",
          });
      const { plan, ...access } =
        await require("../billing/patronAccess").overviewForUser(
          pool,
          req.user
        );
      res
        .set("Cache-Control", "no-store")
        .json({ success: true, data: access });
    } catch (error) {
      next(error);
    }
  });
  router.post("/selection", authenticate, ownerOnly, async (req, res, next) => {
    try {
      const data = await require("../billing/patronAccess").chooseActive(
        pool,
        req.user.UserID,
        req.body.activePatronIds
      );
      res.json({ success: true, data });
    } catch (error) {
      next(error);
    }
  });

  router.post(
    "/create",
    authenticate,
    require("../billing/access").requirePatronRegistration,
    controller.createPatron
  );

  router.get(
    "/list",
    authenticate,
    (req, res, next) => {
      res.set("Cache-Control", "no-store");
      next();
    },
    controller.getPatronList
  );

  router.get("/details/:patronId", authenticate, controller.getPatronDetails);

  router.post("/delete", authenticate, ownerOnly, async (req, res, next) => {
    try {
      const { assertPatronAccess } = require("../middlewares/careAccess.middleware");
      await assertPatronAccess(pool, req.user, req.body.patronId);
      await require("../billing/access").assertPaidFamilyWrite(pool, req.user, req.body.patronId);
      return controller.deletePatron(req, res, next);
    } catch (error) {
      next(error);
    }
  });

  router.get("/check-limit", authenticate, controller.checkPatronLimit);

  return router;
};
module.exports = createPatronRouter({ pool: require("../config/db") });
module.exports.createPatronRouter = createPatronRouter;
