const express = require('express');
const createBmiRouter = ({ service, authenticate }) => {
  const router = express.Router();
  router.use(authenticate);
  router.use((req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
  const handle = fn => async (req, res, next) => {
    try { res.json({ success: true, data: await fn(req) }); }
    catch (error) {
      if (error.status) return res.status(error.status).json({ success: false, message: error.message });
      next(error);
    }
  };
  router.get('/me/measurements', handle(r => service.history(r.user, r.query)));
  router.post('/me/measurements', handle(r => {
    if (Object.keys(r.query).length) throw Object.assign(new Error('No query parameters are accepted when saving.'), { status: 400 });
    return service.save(r.user, r.body);
  }));
  return router;
};
module.exports = { createBmiRouter };
