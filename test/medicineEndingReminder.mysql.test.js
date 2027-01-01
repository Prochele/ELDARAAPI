const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const mysql = require('mysql2/promise');
const { createMorningReminderRepository } = require('../src/repositories/morningReminder.repository');
const { createMedicineEndingReminderRepository } = require('../src/repositories/medicineEndingReminder.repository');

const socketPath = process.env.MEDICINE_ENDING_TEST_SOCKET;
test('Task 7 real SQL, recipient isolation, capability gating and concurrent delivery claims', {
  skip: !socketPath && 'Set MEDICINE_ENDING_TEST_SOCKET to an isolated /tmp/eldara-* MySQL socket',
}, async t => {
  assert.match(socketPath, /^\/(?:private\/)?tmp\/eldara-[^/]+(?:\/mysql)?\.sock$/);
  const database = `eldara_ending_test_${process.pid}`;
  const admin = await mysql.createConnection({ socketPath, user: 'root', multipleStatements: true });
  let pool;
  try {
    await admin.query(`CREATE DATABASE ${database}; USE ${database};
      CREATE TABLE UserMaster(UserID BIGINT PRIMARY KEY,StatusID INT,MemberGroupID BIGINT,FirstName VARCHAR(100),LastName VARCHAR(100));
      CREATE TABLE RoleMaster(RoleID INT PRIMARY KEY,RoleCode VARCHAR(20));
      CREATE TABLE UserRoleMapping(UserID BIGINT,RoleID INT,IsActive INT);
      CREATE TABLE MedicineMaster(MedicineId BIGINT PRIMARY KEY,PatronId BIGINT,MedicineName VARCHAR(255),ToDate DATE,IsDeleted INT);
      CREATE TABLE MedicineSchedule(ScheduleId BIGINT PRIMARY KEY,MedicineId BIGINT,PatronId BIGINT,ScheduleDate DATE,IsDeleted INT);
      CREATE TABLE CareAssignment(PatronID BIGINT,CaretakerID BIGINT,State VARCHAR(20),FromDate DATE,ToDate DATE);
      CREATE TABLE CaretakerPatronMapping(PatronId BIGINT,CaretakerId BIGINT,IsActive INT);
      CREATE TABLE UserDeviceInfo(UserID BIGINT,DeviceUUID VARCHAR(100),PushToken VARCHAR(255),Platform VARCHAR(20));
      CREATE TABLE UserTokens(UserID BIGINT,AccessToken VARCHAR(500),IsActive BOOLEAN);
      INSERT INTO UserMaster VALUES(1,1,10,'Patron','One'),(2,1,10,'Admin','One'),
        (3,1,20,'Caretaker','Active'),(4,1,20,'Unrelated','Admin'),(5,0,10,'Inactive','Admin'),
        (6,1,20,'Caretaker','Ended'),(7,1,10,'Another','Patron'),(8,1,20,'Caretaker','Future'),
        (9,1,20,'Caretaker','Unmapped'),(10,1,10,'Inactive','Role');
      INSERT INTO RoleMaster VALUES(1,'PT'),(2,'PTA'),(3,'CT');
      INSERT INTO UserRoleMapping VALUES(1,1,1),(2,2,1),(3,3,1),(3,3,1),(4,2,1),(5,2,1),
        (6,3,1),(7,1,1),(8,3,1),(9,3,1),(10,2,0);
      INSERT INTO CareAssignment VALUES(1,3,'active','2026-12-13','2026-12-13'),
        (1,6,'ended','2026-12-01',NULL),(1,8,'active','2026-12-14',NULL),
        (1,9,'active','2026-12-01',NULL);
      INSERT INTO CaretakerPatronMapping VALUES(1,3,1),(1,6,1),(1,8,1),(1,9,0);
      INSERT INTO MedicineMaster VALUES(10,1,'Ending tomorrow','2026-12-14',0),
        (11,1,'Extended','2026-12-20',0),(12,1,'Deleted medicine','2026-12-14',1),
        (13,1,'No active tomorrow','2026-12-14',0),(14,1,'Later cancelled','2026-12-20',0),
        (15,1,'Wrong owner','2026-12-14',0),(16,1,'Already ended','2026-12-13',0);
      INSERT INTO MedicineSchedule VALUES(1,10,1,'2026-12-14',0),(2,10,1,'2026-12-14',0),
        (3,11,1,'2026-12-14',0),(4,11,1,'2026-12-15',0),(5,12,1,'2026-12-14',0),
        (6,13,1,'2026-12-14',1),(7,14,1,'2026-12-14',0),(8,14,1,'2026-12-20',1),
        (9,15,7,'2026-12-14',0),(10,16,1,'2026-12-13',0);
      INSERT INTO UserDeviceInfo VALUES(1,'phone-1','token-1','ANDROID'),(2,'phone-2','token-2','IOS'),
        (3,'phone-3','token-3','ANDROID'),(1,'old-client','token-old','ANDROID');
      INSERT INTO UserTokens VALUES(1,'session-1',1),(2,'session-2',1),(3,'session-3',1);
    `);
    for (const name of ['20261026_morning_reminders.sql','20261213_medicine_ending_reminders.sql']) {
      const sql = fs.readFileSync(path.join(__dirname,'../migrations',name),'utf8');
      await admin.query(sql); await admin.query(sql);
    }
    pool = mysql.createPool({ socketPath, user: 'root', database, dateStrings: ['DATE'], connectionLimit: 4 });
    const repo = createMedicineEndingReminderRepository(pool), schedule = createMorningReminderRepository(pool);

    await t.test('only final active scheduled doses tomorrow, one row per medicine, not stock or parent end date', async () => {
      const rows = await repo.findMedicines('2026-12-13');
      assert.deepEqual(rows.map(r=>r.MedicineId), [10,14]);
      assert.equal(rows[0].EndDate, '2026-12-14');
      assert.equal(rows[0].PatronName, 'Patron One');
      assert.deepEqual(await repo.findMedicines('2026-12-14'), [{
        MedicineId:11,PatronId:1,MedicineName:'Extended',PatronName:'Patron One',EndDate:'2026-12-15',
      }]);
    });

    await t.test('recipient scope is Patron, linked active Admin and active currently authorised Caretaker only', async () => {
      assert.deepEqual((await repo.findRecipients(1,'2026-12-13')).map(r=>r.RecipientID), [1,2,3]);
      assert.deepEqual((await repo.findRecipients(1,'2026-12-14')).map(r=>r.RecipientID), [1,2,8]);
      assert.deepEqual((await repo.findRecipients(2,'2026-12-13')).map(r=>r.RecipientID), [2]);
      await pool.query('UPDATE CaretakerPatronMapping SET IsActive=0 WHERE CaretakerId=3');
      assert.deepEqual((await repo.findRecipients(1,'2026-12-13')).map(r=>r.RecipientID), [1,2]);
      await pool.query('UPDATE CaretakerPatronMapping SET IsActive=1 WHERE CaretakerId=3');
    });

    const register = async (id, uuid=`phone-${id}`, token=`token-${id}`) => {
      await schedule.registerDevice(id,uuid,token,true,`session-${id}`);
      await repo.registerDevice(id,uuid,token,true,`session-${id}`);
    };
    await t.test('old clients cannot receive the new type, even when existing morning reminders work', async () => {
      await schedule.registerDevice(1,'old-client','token-old',true,'session-1');
      assert.equal((await schedule.findDevices(1)).length, 1);
      assert.deepEqual(await repo.findDevices(1), []);
      for (const id of [1,2,3]) await register(id);
      assert.equal((await repo.findDevices(1)).length, 1);
      assert.equal((await repo.findDevices(2))[0].Platform, 'IOS');
    });

    await t.test('preference, logout, token rotation and shared-phone account changes suppress delivery', async () => {
      await pool.query('INSERT INTO UserNotificationPreferences(UserID,MedicineReminderNotificationsEnabled) VALUES(1,0)');
      assert.deepEqual(await repo.findDevices(1), []);
      await pool.query('UPDATE UserNotificationPreferences SET MedicineReminderNotificationsEnabled=1 WHERE UserID=1');
      await pool.query('UPDATE UserTokens SET IsActive=0 WHERE UserID=1');
      assert.deepEqual(await repo.findDevices(1), []);
      await pool.query('UPDATE UserTokens SET IsActive=1 WHERE UserID=1');
      await schedule.registerDevice(2,'phone-1','token-1',true,'session-2');
      assert.deepEqual(await repo.findDevices(1), []);
      await register(1);
      await pool.query("UPDATE UserDeviceInfo SET PushToken='rotated' WHERE DeviceUUID='phone-1'");
      assert.deepEqual(await repo.findDevices(1), []);
      await pool.query("UPDATE UserDeviceInfo SET PushToken='token-1' WHERE DeviceUUID='phone-1'");
      await repo.registerDevice(1,'phone-1','token-1',false);
      assert.deepEqual(await repo.findDevices(1), []);
      await register(1);
      await schedule.unregisterDevice(1,'phone-1');
      assert.deepEqual(await repo.findDevices(1), []);
      await register(1);
    });

    await t.test('fresh checks suppress schedule extension/deletion, revoked care and changed preferences', async () => {
      const phone = (await repo.findDevices(3))[0];
      assert.ok(await repo.currentDelivery(10,1,3,phone,'2026-12-13'));
      await pool.query("INSERT INTO MedicineSchedule VALUES(99,10,1,'2026-12-15',0)");
      assert.equal(await repo.currentDelivery(10,1,3,phone,'2026-12-13'), null);
      await pool.query('DELETE FROM MedicineSchedule WHERE ScheduleId=99');
      await pool.query('UPDATE MedicineMaster SET IsDeleted=1 WHERE MedicineId=10');
      assert.equal(await repo.currentDelivery(10,1,3,phone,'2026-12-13'), null);
      await pool.query('UPDATE MedicineMaster SET IsDeleted=0 WHERE MedicineId=10');
      await pool.query("UPDATE CareAssignment SET State='ended' WHERE CaretakerID=3");
      assert.equal(await repo.currentDelivery(10,1,3,phone,'2026-12-13'), null);
      await pool.query("UPDATE CareAssignment SET State='active' WHERE CaretakerID=3");
      await pool.query('INSERT INTO UserNotificationPreferences(UserID,MedicineReminderNotificationsEnabled) VALUES(3,0)');
      assert.equal(await repo.currentDelivery(10,1,3,phone,'2026-12-13'), null);
    });

    await t.test('overlapping workers claim exactly once, retry delay works, sent and permanent failures stay closed', async () => {
      const event = { ScheduleDate:'2026-12-13',ReminderType:'MEDICINE_ENDING',SourceID:10,RecipientID:1 };
      const phone = { DeviceUUID:'phone-1' };
      const claims = await Promise.all([repo.claim(event,phone),repo.claim(event,phone)]);
      assert.equal(claims.filter(Boolean).length, 1);
      await repo.fail(claims.find(Boolean),'fixture-transient',false);
      assert.equal(await repo.claim(event,phone), null);
      await pool.query('UPDATE MorningReminderDeliveries SET NextAttemptAt=UTC_TIMESTAMP()-INTERVAL 1 MINUTE');
      const retry = await repo.claim(event,phone); assert.ok(retry);
      await repo.complete(retry);
      assert.equal(await repo.claim(event,phone), null);
      const another = {...event,SourceID:14};
      await repo.fail(await repo.claim(another,phone),'no-longer-eligible',true);
      assert.equal(await repo.claim(another,phone), null);
      const [[counts]] = await pool.query('SELECT COUNT(*) n FROM MedicineMaster');
      assert.equal(counts.n, 7);
    });
  } finally {
    if (pool) await pool.end();
    await admin.query(`DROP DATABASE ${database}`);
    await admin.end();
  }
});
