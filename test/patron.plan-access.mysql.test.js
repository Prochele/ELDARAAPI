const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const access = require('../src/billing/patronAccess');
const { createRegisteredPatron } = require('../src/billing/patronRegistration');
const { assertPaidFamilyWrite } = require('../src/billing/access');
const changes = require('../src/billing/planChanges');
const { POLICY_VERSION } = require('../src/privacy/domain');

const applyMigration = async pool => {
  const source = fs.readFileSync(path.resolve(__dirname, '../../ELDARADB/MIGRATIONS/2026-12-09-patron-plan-access.sql'), 'utf8');
  let delimiter = ';', statement = '';
  for (const line of source.split('\n')) {
    const command = /^DELIMITER\s+(\S+)/i.exec(line.trim());
    if (command) { delimiter = command[1]; continue; }
    statement += line + '\n';
    if (statement.trimEnd().endsWith(delimiter)) {
      const sql = statement.trimEnd().slice(0, -delimiter.length).trim();
      if (sql) await pool.query(sql);
      statement = '';
    }
  }
};
const socket = process.env.BILLING_TEST_SOCKET;
(socket ? test : test.skip)('plan limits, expiry, selected Family patrons and restoration on isolated MySQL', async t => {
  assert.equal(socket, '/private/tmp/eldara-billing-test.sock');
  const mysql = require('mysql2/promise');
  const database = `eldara_patron_access_test_${process.pid}`;
  const admin = await mysql.createConnection({ socketPath: socket, user: 'root' });
  await admin.query(`CREATE DATABASE ${database}`);
  const pool = mysql.createPool({ socketPath: socket, user: 'root', database, multipleStatements: true, connectionLimit: 8, timezone: 'Z' });
  const prior = process.env.PLAN_CONTROLS_ENABLED;
  process.env.PLAN_CONTROLS_ENABLED = 'true';
  try {
    await pool.query(`
      CREATE TABLE PlanMaster(PlanID INT PRIMARY KEY,PlanCode VARCHAR(50),PlanName VARCHAR(100),MonthlyPrice DECIMAL(10,2),IsActive BIT DEFAULT 1,MaxPTProfiles INT);
      CREATE TABLE MemberGroupMaster(MemberGroupID BIGINT PRIMARY KEY,PlanID INT,PlanStartDate DATETIME(3),PlanEndDate DATETIME(3) NOT NULL,IsPlanActive BIT,AutoRenewal BIT,IsActive BIT,UpdatedBy BIGINT,UpdatedDate DATETIME);
      CREATE TABLE UserMaster(UserID BIGINT AUTO_INCREMENT PRIMARY KEY,FirstName VARCHAR(100),LastName VARCHAR(100),MobileNumber VARCHAR(15) UNIQUE,EmailID VARCHAR(150) UNIQUE,GenderID INT,DOB DATE,StatusID INT,GeoMappingID INT,MemberGroupID BIGINT,CreatedOn DATETIME);
      CREATE TABLE UserRoleMapping(UserID BIGINT,RoleID INT,IsActive BIT,CreatedOn DATETIME);
      CREATE TABLE RoleMaster(RoleID INT PRIMARY KEY,RoleCode VARCHAR(20));
      CREATE TABLE GeoMappingDetails(GeoMappingID INT PRIMARY KEY,CountryID INT,ProvinceID INT,DistrictID INT,CityID INT,AreaID INT);
      CREATE TABLE CaretakerPatronMapping(PatronId BIGINT,CaretakerId BIGINT,IsActive INT);
      CREATE TABLE CareAssignment(PatronID BIGINT,CaretakerID BIGINT,State VARCHAR(20),FromDate DATE,ToDate DATE);
      CREATE TABLE ReminderSentinel(ID INT PRIMARY KEY,ValueText VARCHAR(50));
      INSERT INTO ReminderSentinel VALUES(1,'existing reminders preserved');
      INSERT INTO PlanMaster VALUES(1,'BASIC','Self',0,1,99),(2,'STANDARD','Family',0,1,99),(3,'PREMIUM','Premium',799,1,99);
      INSERT INTO RoleMaster VALUES(1,'PT'),(2,'PTA'),(3,'CT');
      INSERT INTO GeoMappingDetails VALUES(1,1,1,1,1,1);
      INSERT INTO MemberGroupMaster VALUES(1,3,'2026-12-09','2030-01-01',1,0,1,NULL,NULL),(2,2,'2026-12-09','2030-01-01',1,0,1,NULL,NULL);
      INSERT INTO UserMaster(UserID,FirstName,LastName,MobileNumber,StatusID,GeoMappingID,MemberGroupID) VALUES(1,'First','Owner','9000000001',1,1,1),(2,'Other','Owner','9000000002',1,1,2);
      INSERT INTO UserRoleMapping VALUES(1,2,1,UTC_TIMESTAMP()),(1,1,1,UTC_TIMESTAMP()),(2,2,1,UTC_TIMESTAMP());
    `);
    await applyMigration(pool); await applyMigration(pool);
    for (const name of ['2026-12-03-india-billing.sql','2026-12-05-privacy-controls.sql','2026-12-06-resumable-paid-access.sql'])
      await pool.query(fs.readFileSync(path.resolve(__dirname, '../../ELDARADB/MIGRATIONS', name), 'utf8'));
    await t.test('legacy non-null expiry rejects a downgrade atomically; migration preserves dates and precision and can be rerun', async () => {
      const [before] = await pool.query('SELECT MemberGroupID,PlanID,PlanStartDate,PlanEndDate FROM MemberGroupMaster ORDER BY MemberGroupID');
      const warning = {noticeVersion:POLICY_VERSION,planCode:'PREMIUM',planEndDate:before[0].PlanEndDate};
      await assert.rejects(changes.changeToFree(pool,1,2,warning), e=>e.code==='ER_BAD_NULL_ERROR');
      const [unchanged] = await pool.query('SELECT MemberGroupID,PlanID,PlanStartDate,PlanEndDate FROM MemberGroupMaster ORDER BY MemberGroupID');
      assert.deepEqual(unchanged,before);
      for (const table of ['BillingAccessReset','PlanChangeEvent','PatronPlanSelection']) {
        const [[row]] = await pool.query('SELECT COUNT(*) n FROM '+table);
        assert.equal(row.n,0,table+' must roll back with the rejected downgrade');
      }
      const migration=fs.readFileSync(path.resolve(__dirname,'../../ELDARADB/MIGRATIONS/2026-12-10-free-plan-expiry-nullable.sql'),'utf8');
      await pool.query(migration); await pool.query(migration);
      const [after] = await pool.query('SELECT MemberGroupID,PlanID,PlanStartDate,PlanEndDate FROM MemberGroupMaster ORDER BY MemberGroupID');
      assert.deepEqual(after,before);
      const [[column]]=await pool.query("SELECT COLUMN_TYPE,IS_NULLABLE FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='MemberGroupMaster' AND COLUMN_NAME='PlanEndDate'");
      assert.equal(column.IS_NULLABLE,'YES'); assert.equal(column.COLUMN_TYPE,'datetime(3)');
    });
    let contact = 20;
    const input = owner => ({ ptaUserId: owner, firstName: 'Fixture', lastName: 'Patron', mobileNumber: `900000${String(++contact).padStart(4,'0')}`, emailId: `patron${contact}@example.invalid`, countryId:1,provinceId:1,districtId:1,cityId:1,areaId:1 });
    await t.test('Premium admits five concurrent registrations and rejects the sixth; Self is additional', async () => {
      const results = await Promise.allSettled(Array.from({length:6}, () => createRegisteredPatron(pool, input(1))));
      assert.equal(results.filter(x => x.status === 'fulfilled').length, 5);
      assert.equal(results.filter(x => x.status === 'rejected').length, 1);
      const snapshot = await access.overview(pool,1);
      assert.ok(snapshot.refreshAfterMs > 0 && snapshot.refreshAfterMs <= 86400000);
      assert.equal(snapshot.activeCount,5); assert.equal(snapshot.registeredCount,5);
      const [[limit]] = (await pool.query('CALL sp_check_patron_limit(1)'))[0];
      assert.equal(limit.PatronCount,5); assert.equal(limit.PatronLimit,5);
    });
    await t.test('free Family admits two concurrent registrations and rejects a third', async () => {
      const results = await Promise.allSettled(Array.from({length:3}, () => createRegisteredPatron(pool, input(2))));
      assert.equal(results.filter(x => x.status === 'fulfilled').length,2);
      const snapshot = await access.overview(pool,2);
      assert.equal(snapshot.activeCount,2);
      await assertPaidFamilyWrite(pool,{UserID:2,RoleCode:'PTA'},snapshot.active[0].UserID);
    });
    const premiumPatrons = (await access.overview(pool,1)).active;
    const chosen = [Number(premiumPatrons[1].UserID),Number(premiumPatrons[4].UserID)];
    await pool.query("INSERT INTO UserMaster(UserID,FirstName,LastName,MobileNumber,StatusID) VALUES(100,'Fixture','Caretaker','9000000100',1)");
    await pool.query('INSERT INTO UserRoleMapping VALUES(100,3,1,UTC_TIMESTAMP())');
    for(const id of [1,...premiumPatrons.map(p=>Number(p.UserID))]) {
      await pool.query('INSERT INTO CaretakerPatronMapping VALUES(?,100,1)',[id]);
      await pool.query("INSERT INTO CareAssignment VALUES(?,100,'active','2026-01-01',NULL)",[id]);
    }
    const warning = { planCode:'PREMIUM', planEndDate:'2030-01-01T00:00:00Z', noticeVersion:POLICY_VERSION };
    await t.test('invalid or foreign downgrade selections roll back without changing the plan', async () => {
      for (const ids of [undefined,[chosen[0],chosen[0]],[chosen[0],2],[chosen[0]]])
        await assert.rejects(changes.changeToFree(pool,1,2,warning,ids));
      assert.equal((await access.overview(pool,1)).activeCount,5);
    });
    await t.test('downgrade activates exactly the chosen two and preserves three view-only patrons', async () => {
      await changes.changeToFree(pool,1,2,warning,chosen);
      const snapshot = await access.overview(pool,1);
      assert.deepEqual(snapshot.active.map(x=>Number(x.UserID)).sort(),chosen.sort());
      assert.equal(snapshot.previous.length,3); assert.equal(snapshot.registeredCount,5);
      await assertPaidFamilyWrite(pool,{UserID:1,RoleCode:'PTA'},chosen[0]);
      await assert.rejects(assertPaidFamilyWrite(pool,{UserID:1,RoleCode:'PTA'},snapshot.previous[0].UserID),e=>e.status===402);
      await assert.rejects(createRegisteredPatron(pool,input(1)),e=>e.status===409);
      const caretaker=await access.overviewForUser(pool,{UserID:100,RoleCode:'CT'});
      assert.equal(caretaker.activeCount,3); assert.equal(caretaker.previous.length,3);
      await assertPaidFamilyWrite(pool,{UserID:100,RoleCode:'CT'},chosen[0]);
      await assertPaidFamilyWrite(pool,{UserID:100,RoleCode:'CT'},1);
      await assert.rejects(assertPaidFamilyWrite(pool,{UserID:100,RoleCode:'CT'},snapshot.previous[0].UserID),e=>e.status===402);
    });
    await t.test('HTTP access and selection use the authenticated owner, reject spoofing and do not cache records', async () => {
      const express = require('express');
      const { createPatronRouter } = require('../src/routes/patron.routes');
      const app = express(); app.use(express.json());
      app.use(createPatronRouter({ pool, controller: { ...require('../src/controllers/patron.controller'), deletePatron: (req,res) => res.json({success:true}) }, authenticate: (req,res,next) => {
        if (!req.headers.authorization) return res.status(401).json({success:false});
        req.user = req.headers.authorization==='Bearer caretaker'?{UserID:100,RoleCode:'CT'}:{UserID:1,RoleCode:'PTA'}; next();
      }}));
      app.use((error,req,res,next)=>res.status(error.status||500).json({success:false}));
      const server = await new Promise(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));});
      const root = `http://127.0.0.1:${server.address().port}`;
      try {
        assert.equal((await fetch(root+'/access')).status,401);
        const postDelete = (patronId, who='owner') => fetch(root+'/delete',{method:'POST',headers:{Authorization:`Bearer ${who}`,'Content-Type':'application/json'},body:JSON.stringify({patronId})});
        const retainedId=(await access.overview(pool,1)).previous[0].UserID;
        assert.equal((await postDelete(retainedId)).status,402);
        assert.equal((await postDelete(chosen[0],'caretaker')).status,403);
        assert.equal((await postDelete(100)).status,403);
        assert.equal((await postDelete(chosen[0])).status,200);
        const caretaker=await fetch(root+'/access',{headers:{Authorization:'Bearer caretaker'}});
        assert.equal(caretaker.status,200); assert.equal((await caretaker.json()).data.previous.length,3);
        assert.equal((await fetch(root+'/selection',{method:'POST',headers:{Authorization:'Bearer caretaker','Content-Type':'application/json'},body:JSON.stringify({activePatronIds:chosen})})).status,403);
        const response = await fetch(root+'/access',{headers:{Authorization:'Bearer owner'}});
        assert.equal(response.headers.get('cache-control'),'no-store');
        const body = await response.json();
        assert.equal(body.data.active.length,2); assert.equal(body.data.previous.length,3);
        const invalid = await fetch(root+'/selection',{method:'POST',headers:{Authorization:'Bearer owner','Content-Type':'application/json'},body:JSON.stringify({userId:2,activePatronIds:[chosen[0],2]})});
        assert.equal(invalid.status,409);
        assert.deepEqual((await access.overview(pool,1)).active.map(x=>Number(x.UserID)).sort(),chosen.sort());
      } finally { await new Promise(resolve=>server.close(resolve)); }
    });
    await t.test('resuming restores all five without payment or changing the original expiry', async () => {
      await changes.resumePaidAccess(pool,1,3);
      const snapshot = await access.overview(pool,1);
      assert.equal(snapshot.activeCount,5); assert.equal(snapshot.previous.length,0);
      assert.equal(snapshot.plan.PlanEndDate.toISOString(),'2030-01-01T00:00:00.000Z');
      const [[purchases]] = await pool.query('SELECT COUNT(*) n FROM BillingPurchase');
      assert.equal(purchases.n,0);
    });
    await t.test('expiry retains all five separately and blocks stale family writes and registration', async () => {
      await pool.query("UPDATE MemberGroupMaster SET PlanEndDate='2020-01-01' WHERE MemberGroupID=1");
      const snapshot = await access.overview(pool,1);
      assert.equal(snapshot.effectivePlanCode,'BASIC'); assert.deepEqual(snapshot.active,[]); assert.equal(snapshot.previous.length,5);
      const caretaker=await access.overviewForUser(pool,{UserID:100,RoleCode:'CT'});
      assert.deepEqual(caretaker.active.map(p=>Number(p.UserID)),[1]); assert.equal(caretaker.previous.length,5);
      await assert.rejects(assertPaidFamilyWrite(pool,{UserID:100,RoleCode:'CT'},premiumPatrons[0].UserID),e=>e.status===402);
      await assertPaidFamilyWrite(pool,{UserID:premiumPatrons[0].UserID,RoleCode:'PT'},premiumPatrons[0].UserID);
      await assertPaidFamilyWrite(pool,{UserID:1,RoleCode:'PTA'},1);
      await assert.rejects(assertPaidFamilyWrite(pool,{UserID:1,RoleCode:'PTA'},premiumPatrons[0].UserID),e=>e.status===402);
      await assert.rejects(createRegisteredPatron(pool,input(1)));
      const p = input(1);
      const [[result]] = (await pool.query('CALL sp_create_patron(?,?,?,?,?,?,?,?,?,?,?,?)', [1,p.firstName,p.lastName,p.mobileNumber,p.emailId,null,null,1,1,1,1,1]))[0];
      assert.equal(result.IsSuccess,0);
      const [[sentinel]] = await pool.query('SELECT ValueText FROM ReminderSentinel WHERE ID=1');
      assert.equal(sentinel.ValueText,'existing reminders preserved');
    });
    await t.test('Self registration is rejected and renewal restores the existing five', async () => {
      await pool.query('UPDATE MemberGroupMaster SET PlanID=1,PlanEndDate=NULL WHERE MemberGroupID=1');
      await assert.rejects(createRegisteredPatron(pool,input(1)));
      await pool.query("UPDATE MemberGroupMaster SET PlanID=3,PlanEndDate='2030-02-01' WHERE MemberGroupID=1");
      const snapshot = await access.overview(pool,1);
      assert.equal(snapshot.activeCount,5); assert.equal(snapshot.previous.length,0);
    });
    await t.test('an ended caretaker assignment disappears from both active and previous lists',async()=>{
      const id=Number(premiumPatrons[0].UserID);
      await pool.query("UPDATE CareAssignment SET State='ended' WHERE PatronID=? AND CaretakerID=100",[id]);
      const ct=await access.overviewForUser(pool,{UserID:100,RoleCode:'CT'});
      assert.equal([...ct.active,...ct.previous].some(p=>Number(p.UserID)===id),false);
      await assert.rejects(require('../src/middlewares/careAccess.middleware').assertPatronAccess(pool,{UserID:100,RoleCode:'CT'},id),e=>e.status===403);
    });
    await t.test('legacy procedure also serializes Family and Premium caps and rejects Self registration', async () => {
      await pool.query(`INSERT INTO MemberGroupMaster VALUES(30,1,'2026-12-09',NULL,1,0,1,NULL,NULL);
        INSERT INTO UserMaster(UserID,FirstName,LastName,MobileNumber,StatusID,GeoMappingID,MemberGroupID) VALUES(50,'Legacy','Owner','9000099999',1,1,30);
        INSERT INTO UserRoleMapping VALUES(50,2,1,UTC_TIMESTAMP());`);
      const legacy = async () => {
        const p=input(50);
        const [[result]]=(await pool.query('CALL sp_create_patron(?,?,?,?,?,?,?,?,?,?,?,?)',[50,p.firstName,p.lastName,p.mobileNumber,p.emailId,null,null,1,1,1,1,1]))[0];
        return result;
      };
      assert.equal((await legacy()).IsSuccess,0);
      await pool.query('UPDATE MemberGroupMaster SET PlanID=2 WHERE MemberGroupID=30');
      assert.equal((await Promise.all(Array.from({length:3},legacy))).filter(x=>x.IsSuccess===1).length,2);
      await pool.query("UPDATE MemberGroupMaster SET PlanID=3,PlanEndDate='2030-01-01' WHERE MemberGroupID=30");
      assert.equal((await Promise.all(Array.from({length:4},legacy))).filter(x=>x.IsSuccess===1).length,3);
      assert.equal((await access.overview(pool,50)).registeredCount,5);
    });
  } finally {
    if (prior === undefined) delete process.env.PLAN_CONTROLS_ENABLED; else process.env.PLAN_CONTROLS_ENABLED=prior;
    await pool.end(); await admin.query(`DROP DATABASE ${database}`); await admin.end();
  }
});
