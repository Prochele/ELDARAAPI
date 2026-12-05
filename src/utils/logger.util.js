// Callers use fixed event names and minimal structured metadata.
// Never log whole Error objects: database/provider messages may contain records.
const safeError = error => ({
  code: typeof error?.code === 'string' && /^[A-Z][A-Z0-9_]{0,49}$/.test(error.code)
    ? error.code : 'INTERNAL_ERROR',
});

const info = (message, meta = {}) => {
  console.log(`[INFO] ${message}`, meta);
};

const error = (message, meta = {}) => {
  console.error(`[ERROR] ${message}`, meta);
};

module.exports = {
  info,
  error,
  safeError,
};
