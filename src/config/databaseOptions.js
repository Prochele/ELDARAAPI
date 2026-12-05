const fs = require('node:fs');
const net = require('node:net');

// A private provider CA can be supplied without disabling certificate checks.
// There is deliberately no environment switch for insecure TLS.
const databaseOptions = (source = process.env, readFile = fs.readFileSync, connect = net.createConnection) => {
  const ca = source.DB_TLS_CA_FILE ? readFile(source.DB_TLS_CA_FILE, 'utf8') : source.DB_TLS_CA;
  if (ca && !String(ca).includes('-----BEGIN CERTIFICATE-----')) throw new Error('DB TLS CA must contain a PEM certificate.');
  const serverName = source.DB_TLS_SERVER_NAME;
  if (serverName && (!ca || !source.DB_HOST || !/^[A-Za-z0-9._-]{1,253}$/.test(serverName)))
    throw new Error('A separate certificate identity requires a trusted provider CA and explicit network host.');
  const port = Number(source.DB_PORT || 3306);
  return {
    dateStrings: ['DATE'], host: serverName || source.DB_HOST, port,
    // A TCP proxy's address can differ from the certificate's verified identity.
    // mysql2 verifies the certificate against `host`; connect the underlying
    // socket to the explicit network endpoint without weakening TLS checks.
    ...(serverName ? { stream: () => {
      const socket = connect({host: source.DB_HOST, port});
      socket.setNoDelay(true);
      socket.on('connect', () => socket.setKeepAlive(true, 0));
      return socket;
    }} : {}),
    user: source.DB_USER, password: source.DB_PASSWORD, database: source.DB_NAME,
    connectTimeout: 10000, waitForConnections: true, connectionLimit: 10,
    ssl: { rejectUnauthorized: true, verifyIdentity: true, ...(ca ? { ca } : {}) },
  };
};
module.exports = { databaseOptions };
