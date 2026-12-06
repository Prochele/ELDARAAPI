const logger = require('../utils/logger.util');

/**
 * Centralized error handling middleware
 */
const errorHandler = (err, req, res, next) => {
  if (Number.isInteger(err.status) && ((err.status >= 400 && err.status < 500) || err.status === 503)) {
    return res.status(err.status).json({ success: false, message: err.message });
  }
  logger.error('Unhandled exception', {
    path: req.originalUrl,
    method: req.method,
    message: err.message,
  });

  return res.status(500).json({
    success: false,
    message: 'Internal server error',
  });
};

module.exports = errorHandler;
