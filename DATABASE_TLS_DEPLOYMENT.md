# Database trust: verified preparation

Checked 5 December 2026. No database restart, certificate replacement, data write or production application configuration change was made.

## What was verified

The existing authenticated Railway account identified the ELDARADEV project, production environment and MySQL service. With the owner's specific approval, a temporary SSH public key was registered. Only the public `ca.pem` and `server-cert.pem` were retrieved from that service's `/var/lib/mysql` volume. No private database key or application record was retrieved. The SSH key was removed; Railway confirmed no registered SSH keys remain, and the temporary local SSH private key was removed.

The server certificate chains successfully to the retrieved CA. It has no SAN extension; its subject is `MySQL_Server_9.4.0_Auto_Generated_Server_Certificate`. That identity is different from the public TCP proxy address. Supplying only the CA therefore still fails identity verification.

`databaseOptions.js` now supports an explicitly configured private certificate identity separately from the TCP destination. mysql2's normal certificate-chain and identity checks remain enabled. A separate identity requires an explicit trusted CA. The underlying socket connects to `DB_HOST`/`DB_PORT`; mysql2 verifies the TLS peer against `DB_TLS_SERVER_NAME`. This is verification of the authenticated private service identity, not a claim that the certificate covers the proxy's DNS name.

Actual read-only checks against the configured database endpoint:

- Correct provider CA + verified private identity: **passed, TLS 1.3**; `SELECT 1` and TLS session-status checks only.
- Same CA + incorrect identity: **rejected** before normal queries.
- Unrelated disposable-test CA + correct identity: **rejected**.

The public CA is saved as `certificates/railway-mysql-ca.pem`. Server certificate SHA-256 fingerprint at inspection: `D0:31:45:25:47:43:92:A5:82:7C:D9:DD:8A:72:9C:9C:74:5D:A0:64:33:7F:1E:B4:47:6F:C6:30:FC:80:2B:47`. Its validity was 19 April 2026 to 16 April 2036. This is an evidence checkpoint, not a configured leaf-certificate pin or an adopted ten-year rotation policy.

## Configuration for the separately approved rollout

Retain the intended network endpoint, credentials and schema in the existing `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD`, `DB_NAME`. Add:

```dotenv
DB_TLS_CA_FILE=certificates/railway-mysql-ca.pem
DB_TLS_SERVER_NAME=MySQL_Server_9.4.0_Auto_Generated_Server_Certificate
```

Resolve the CA path against the actual application working directory. Use these values only for the inspected service after confirming the deployment target; a staging service or replacement database may have a different CA/identity. Supply an independently verified new CA/identity when Railway replaces or rotates these certificates. Do not disable verification to work around rotation failures.

Before deploying, run `node scripts/database-tls-preflight.cjs` with the intended configuration through the approved environment/secret mechanism. The script does not load `.env` by itself and prints no host, user, password, raw error or record contents. A local deliberate check can use `node --env-file=.env scripts/database-tls-preflight.cjs`. It performs no migration or health query.

The operator CLIs use their separate least-privilege credentials. Configure `PRIVACY_OPERATOR_CA` with the trusted public CA path and `PRIVACY_OPERATOR_TLS_SERVER_NAME` with the verified service identity, plus the explicit operator host/port/database/user/password. They do not inherit the app's connection or execution authority. Local disposable tests may explicitly select `PRIVACY_OPERATOR_SOCKET`.

The certificate-access obstacle is resolved in preparation. Applying environment values, deploying the API and running post-deployment functional checks are still the separately held release stage.
