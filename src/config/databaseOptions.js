const fs = require('node:fs');

// A private provider CA can be supplied without disabling certificate checks.
// There is deliberately no environment switch for insecure TLS.
const databaseOptions = (source = process.env, readFile = fs.readFileSync) => {
  const ca = source.DB_TLS_CA_FILE ? readFile(source.DB_TLS_CA_FILE, 'utf8') : source.DB_TLS_CA;
  if (ca && !String(ca).includes('-----BEGIN CERTIFICATE-----')) throw new Error('DB TLS CA must contain a PEM certificate.');
  return {
    dateStrings: ['DATE'], host: source.DB_HOST, port: Number(source.DB_PORT || 3306),
    user: source.DB_USER, password: source.DB_PASSWORD, database: source.DB_NAME,
    connectTimeout: 10000, waitForConnections: true, connectionLimit: 10,
    ssl: { rejectUnauthorized: true, verifyIdentity: true, ...(ca ? { ca } : {}) },
  };
};
module.exports = { databaseOptions };
