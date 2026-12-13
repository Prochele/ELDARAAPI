const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const mysql = require('mysql2/promise');
const { createBmiService } = require('../src/services/bmi.service');
const { createBmiRouter } = require('../src/routes/bmi.routes');
const { createAuthenticateSession } = require('../src/middlewares/session.middleware');
const socketPath = process.env.BMI_TEST_SOCKET;

test('personal BMI persistence, authenticated isolation, retry safety and history against isolated MySQL', { skip: !socketPath }, async t => {
  const database = `bmi_test_${process.pid}`;
  const connection = await mysql.createConnection({ socketPath, user: 'root', multipleStatements: true });
  let pool;
  try {
    await connection.query(`CREATE DATABASE ${database}`);
    await connection.changeUser({ database });
    await connection.query(`CREATE TABLE UserMaster(UserID BIGINT PRIMARY KEY,StatusID INT);
      CREATE TABLE RoleMaster(RoleID INT PRIMARY KEY,RoleCode VARCHAR(20));
      CREATE TABLE UserRoleMapping(UserID BIGINT,RoleID INT,IsActive INT);
      CREATE TABLE UserTokens(UserID BIGINT,AccessToken VARCHAR(30),IsActive BOOL);
      INSERT INTO UserMaster VALUES(1,1),(2,1),(3,1),(4,0);
      INSERT INTO RoleMaster VALUES(1,'PTA'),(2,'PT'),(3,'CT');
      INSERT INTO UserRoleMapping VALUES(1,1,1),(2,2,1),(3,3,1),(4,2,1);
      INSERT INTO UserTokens VALUES(1,'admin',1),(2,'patron',1),(3,'caretaker',1),(4,'inactive',1),(2,'expired',0);`);
    const sql = fs.readFileSync(path.join(__dirname, '../migrations/20261213_personal_bmi.sql'), 'utf8');
    assert.equal(sql, fs.readFileSync(path.join(__dirname, '../../ELDARADB/MIGRATIONS/2026-12-13-personal-bmi.sql'), 'utf8'));
    await connection.query(sql);
    await connection.query(sql);
    pool = mysql.createPool({ socketPath, user: 'root', database, connectionLimit: 4 });
    let now = new Date('2026-12-13T18:35:00.123Z');
    const service = createBmiService({ pool, clock: () => now });
    const router = createBmiRouter({ service, authenticate: createAuthenticateSession(pool, { retentionEnabled: () => false }) });
    const request = (token, method = 'GET', body, suffix = '') => new Promise((resolve, reject) => {
      const url = `/me/measurements${suffix}`;
      const req = { url, method, body, headers: token ? { authorization: `Bearer ${token}` } : {},
        query: Object.fromEntries(new URL(url, 'http://bmi.test').searchParams) };
      const headers = {};
      const res = { statusCode: 200, set(k,v) { headers[k] = v; return this; },
        status(s) { this.statusCode = s; return this; },
        json(value) { resolve({ status: this.statusCode, value, headers }); } };
      router.handle(req, res, error => error ? reject(error) : resolve({ status: 404 }));
    });
    const body = (clientId, extra = {}) => ({ clientId, heightCm: 170, weightKg: 72, ...extra });
    const user = { UserID: 2, RoleCode: 'PT' };
    await t.test('authentication and owner spoofing are enforced by real middleware and router', async () => {
      for (const token of [null, 'inactive', 'expired', 'wrong']) {
        assert.equal((await request(token)).status, 401);
        assert.equal((await request(token, 'POST', body('blocked-00000001'))).status, 401);
      }
      for (const extra of [{ userId: 1 }, { patronId: 1 }, { recordedAt: '2020-01-01' }, { bmi: 1 }]) {
        assert.equal((await request('patron', 'POST', body('spoofed-00000001', extra))).status, 400);
      }
      for (const suffix of ['?userId=1', '?patronId=1', '?cursor=bad']) assert.equal((await request('patron', 'GET', undefined, suffix)).status, 400);
      assert.equal((await request('patron', 'POST', body('spoofed-00000002'), '?userId=1')).status, 400);
      assert.equal((await request('patron')).headers['Cache-Control'], 'no-store');
    });
    let saved;
    await t.test('saved measurements survive new service instances and retain independent dates and measurements', async () => {
      const response = await request('patron', 'POST', body('measurement-00001'));
      assert.equal(response.status, 200);
      saved = response.value.data;
      assert.equal(saved.userId, 2);
      assert.equal(saved.recordedAt, now.toISOString());
      assert.equal(saved.bmi, 72 / (1.7 ** 2));
      const reloaded = await createBmiService({ pool }).history(user);
      assert.deepEqual(reloaded.items, [saved]);
      now = new Date('2026-12-14T07:00:00Z');
      await service.save(user, body('measurement-00002', { heightCm: 171, weightKg: 71.5 }));
      const history = await service.history(user);
      assert.equal(history.items[0].heightCm, 171);
      assert.deepEqual(history.items[1], saved);
    });
    await t.test('admins, patrons and caretakers can access only their own measurements', async () => {
      for (const token of ['admin', 'caretaker']) {
        assert.deepEqual((await request(token)).value.data.items, []);
        assert.equal((await request(token, 'POST', body(`personal-${token}-0001`))).status, 200);
      }
      assert.equal((await request('admin')).value.data.items[0].userId, 1);
      assert.equal((await request('caretaker')).value.data.items[0].userId, 3);
      assert.equal((await request('patron')).value.data.items.length, 2);
    });
    await t.test('simultaneous retries save one record and cannot change its original timestamp or data', async () => {
      const payload = body('retry-measurement-1');
      const results = await Promise.all(Array.from({ length: 4 }, () => service.save(user, payload)));
      assert.equal(new Set(results.map(r => r.id)).size, 1);
      now = new Date('2026-12-15T01:00:00Z');
      assert.deepEqual(await service.save(user, payload), results[0]);
      await assert.rejects(service.save(user, { ...payload, weightKg: 73 }), e => e.status === 409);
    });
    await t.test('validation rejects invalid numbers and database constraints protect persisted measurements', async () => {
      for (const extra of [{ heightCm: 0 }, { heightCm: 301 }, { weightKg: -1 }, { weightKg: 701 },
        { heightCm: '170' }, { weightKg: NaN }, { weightKg: 70.123 }, { clientId: 'short' }]) {
        await assert.rejects(service.save(user, body('invalid-value-0001', extra)), e => e.status === 400);
      }
      await assert.rejects(connection.query("INSERT INTO BMIMeasurement(UserID,ClientID,HeightCm,WeightKg,BMI,RecordedAtUTC) VALUES(2,'invalid-db-00001',0,72,25,UTC_TIMESTAMP())"));
    });
    await t.test('pagination remains stable for same-time records and excludes another account', async () => {
      for (let i = 0; i < 24; i++) await service.save(user, body(`pagination-${String(i).padStart(6, '0')}`));
      const first = await service.history(user);
      assert.equal(first.items.length, 20);
      assert.ok(first.nextCursor);
      const second = await service.history(user, { cursor: first.nextCursor });
      const ids = [...first.items, ...second.items].map(item => item.id);
      assert.equal(ids.length, 27);
      assert.equal(new Set(ids).size, 27);
      assert.ok([...first.items, ...second.items].every(item => item.userId === 2));
      assert.deepEqual(first.items.map(item => item.id), [...first.items.map(item => item.id)].sort((a,b) => b-a));
    });
    await t.test('the new privacy scope is restricted to personal BMI records', () => {
      assert.deepEqual(require('../src/privacy/fulfilment').scopes.ERASE_PERSONAL_BMI.steps, [['BMIMeasurement','UserID=?']]);
    });
  } finally {
    if (pool) await pool.end();
    await connection.query(`DROP DATABASE ${database}`);
    await connection.end();
  }
});
