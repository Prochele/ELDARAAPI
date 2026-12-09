const { validateLoginMobile } = require('../utils/loginMobile.util');
const validateLoginPhone = field => (req, res, next) => {
  const result = validateLoginMobile(field(req));
  if (result.error) return res.status(400).json({ success: false, ...result.error, data: null });
  next();
};
module.exports = { validateLoginPhone };
