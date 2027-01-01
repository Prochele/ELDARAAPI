/**
 * Logger utility
 * (SOC2-safe: no sensitive data)
 */

const info = (message, meta = {}) => {
  console.log(`[INFO] ${message}`, meta);
};

const error = (message, meta = {}) => {
  console.error(`[ERROR] ${message}`, meta);
};

// Billing failures must not log provider errors or customer records.
const safeError = error => ({
  code: typeof error?.code === 'string' && /^[A-Z][A-Z0-9_]{0,49}$/.test(error.code) ? error.code : 'INTERNAL_ERROR',
});

module.exports = {
  safeError,
  info,
  error,
};
