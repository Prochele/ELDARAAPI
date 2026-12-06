const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {randomUUID}=require('node:crypto');
const mysql=require('mysql2/promise');
const d=require('../src/privacy/domain');
const {signupWithConsent}=require('../src/repositories/signup.repository');
const {changeToFree,resumePaidAccess,resumablePaidAccess}=require('../src/billing/planChanges');
const {createBillingRepository}=require('../src/billing/repository');
const socket=process.env.BILLING_TEST_SOCKET;

test('privacy and downgrade controls on a disposable MySQL database',{skip:!socket},async t=>{
  assert.equal(socket,'/private/tmp/eldara-billing-test.sock','Only the isolated temporary test socket is allowed');
  const database=`eldara_privacy_test_${process.pid}`;
  const admin=await mysql.createConnection({socketPath:socket,user:'root',multipleStatements:true});
  await admin.query(`CREATE DATABASE ${database}`);
  const pool=mysql.createPool({socketPath:socket,user:'root',database,multipleStatements:true,timezone:'Z',connectionLimit:6});
  const before={privacy:process.env.PRIVACY_CONTROLS_ENABLED,plan:process.env.PLAN_CONTROLS_ENABLED,billing:process.env.BILLING_INDIA_ENABLED};
  process.env.PRIVACY_CONTROLS_ENABLED='true';process.env.PLAN_CONTROLS_ENABLED='true';process.env.BILLING_INDIA_ENABLED='true';
  const read=async(sql,p=[])=> (await pool.query(sql,p))[0];
  try{
    await pool.query(`
      CREATE TABLE PlanMaster(PlanID INT PRIMARY KEY,PlanCode VARCHAR(50),PlanName VARCHAR(100),MonthlyPrice DECIMAL(10,2),IsActive BIT DEFAULT 1,MaxPTProfiles INT);
      CREATE TABLE MemberGroupMaster(MemberGroupID BIGINT AUTO_INCREMENT PRIMARY KEY,GroupName VARCHAR(100),PlanID INT,PlanStartDate DATETIME,PlanEndDate DATETIME(3),IsPlanActive BIT,AutoRenewal BIT,IsActive BIT,CreatedBy BIGINT,CreatedDate DATETIME,UpdatedBy BIGINT,UpdatedDate DATETIME);
      CREATE TABLE UserMaster(UserID BIGINT AUTO_INCREMENT PRIMARY KEY,FirstName VARCHAR(100),LastName VARCHAR(100),MobileNumber VARCHAR(15) UNIQUE,EmailID VARCHAR(150) UNIQUE,GenderID INT,DOB DATE,StatusID INT,GeoMappingID INT,MemberGroupID BIGINT,CreatedOn DATETIME);
      CREATE TABLE UserRoleMapping(UserID BIGINT,RoleID INT,IsActive BIT,CreatedOn DATETIME);
      CREATE TABLE RoleMaster(RoleID INT PRIMARY KEY,RoleCode VARCHAR(20));
      CREATE TABLE CountryMaster(CountryID INT PRIMARY KEY,CountryCode VARCHAR(10));
      CREATE TABLE ProvinceMaster(ProvinceID INT PRIMARY KEY,ProvinceName VARCHAR(100));
      CREATE TABLE GeoMappingDetails(GeoMappingID INT PRIMARY KEY,CountryID INT,ProvinceID INT,DistrictID INT,CityID INT,AreaID INT);
      CREATE TABLE ReminderSentinel(ID INT PRIMARY KEY,ValueText VARCHAR(50));
      INSERT INTO ReminderSentinel VALUES(1,'Existing reminder unchanged');
      INSERT INTO PlanMaster VALUES(1,'BASIC','Basic',0,1,1),(3,'PREMIUM','Premium',799,1,100);
      INSERT INTO RoleMaster VALUES(1,'PT'),(2,'PTA'),(3,'CT');
      INSERT INTO CountryMaster VALUES(1,'IN');INSERT INTO ProvinceMaster VALUES(1,'Tamil Nadu');
      INSERT INTO GeoMappingDetails VALUES(1,1,1,1,1,1);
      INSERT INTO MemberGroupMaster VALUES(1,'Existing family',3,'2026-01-01','2030-01-01',1,0,1,1,UTC_TIMESTAMP(),NULL,NULL);
      INSERT INTO UserMaster(UserID,FirstName,LastName,MobileNumber,EmailID,StatusID,GeoMappingID,MemberGroupID) VALUES(1,'Test','Owner','9000000001','owner@example.invalid',1,1,1),(2,'Other','User','9000000002','other@example.invalid',1,1,2);
      INSERT INTO UserRoleMapping VALUES(1,2,1,UTC_TIMESTAMP());
    `);
    await pool.query(fs.readFileSync(path.resolve(__dirname,'../migrations/2026-12-03-india-billing.sql'),'utf8'));
    const migration=fs.readFileSync(path.resolve(__dirname,'../migrations/2026-12-06-plan-registration.sql'),'utf8');
    await pool.query(migration);await pool.query(migration);
    const routine=fs.readFileSync(path.resolve(__dirname,'../migrations/2026-12-06-monthly-legacy-signup.sql'),'utf8');
    await pool.query('DROP PROCEDURE IF EXISTS sp_user_signup');
    await pool.query(routine.slice(routine.indexOf('CREATE PROCEDURE')).replace(/END ;;[\s\S]*$/, 'END'));
    await t.test('older clients receive monthly paid access, free plans have no expiry, and failed signup leaves no orphan group',async()=>{
      for (const [planId,number] of [[1,'9000000097'],[3,'9000000098']]) {
        const [[results]]=await pool.query('CALL sp_user_signup(?,?,?,?,?,?,?,?,?,?,?,?,?)',['Legacy','Client',number,number+'@example.invalid',1,'1990-01-01',1,1,1,1,1,planId,1]);
        const [group]=await read('SELECT * FROM MemberGroupMaster WHERE MemberGroupID=?',[results[0].MemberGroupID]);
        if(planId===1)assert.equal(group.PlanEndDate,null);
        else assert.ok(Math.abs(group.PlanEndDate.getTime()-require('../src/billing/domain').addMonth(group.PlanStartDate).getTime())<1000);
      }
      const count=(await read('SELECT COUNT(*) n FROM MemberGroupMaster'))[0].n;
      await assert.rejects(pool.query('CALL sp_user_signup(?,?,?,?,?,?,?,?,?,?,?,?,?)',['Legacy','Client','9000000097','duplicate@example.invalid',1,'1990-01-01',1,1,1,1,1,1,1]));
      assert.equal((await read('SELECT COUNT(*) n FROM MemberGroupMaster'))[0].n,count);
      assert.equal((await read('SELECT PlanEndDate FROM MemberGroupMaster WHERE MemberGroupID=1'))[0].PlanEndDate.toISOString(),'2030-01-01T00:00:00.000Z');
    });
    const consent=d.consent({termsVersion:d.POLICY_VERSION,privacyVersion:d.POLICY_VERSION,termsAccepted:true,coreProcessingAccepted:true},new Date('2026-12-05T00:00:00Z'));
    const profile={firstName:'New',lastName:'User',mobileNumber:'9000000003',emailId:'new@example.invalid',genderId:1,dob:'1990-01-01',countryId:1,provinceId:1,districtId:1,cityId:1,areaId:1,planId:1,legalAcceptance:consent};
    await t.test('ordinary signup commits account, roles and versioned consent together',async()=>{
      const result=await signupWithConsent(profile,pool);assert.equal(result.IsSuccess,1);
      const events=await read('SELECT * FROM PrivacyConsent WHERE UserID=?',[result.UserID]);assert.equal(events.length,1);
      assert.equal(events[0].PrivacyVersion,d.POLICY_VERSION);assert.equal(events[0].AcceptedAt.toISOString(),consent.acceptedAt);
      const [freeGroup]=await read('SELECT PlanEndDate FROM MemberGroupMaster WHERE MemberGroupID=?',[result.MemberGroupID]);
      assert.equal(freeGroup.PlanEndDate,null);
      const paid=await signupWithConsent({...profile,firstName:'Monthly',planId:3,mobileNumber:'9000000018',emailId:'monthly@example.invalid'},pool);
      const [paidGroup]=await read('SELECT PlanStartDate,PlanEndDate FROM MemberGroupMaster WHERE MemberGroupID=?',[paid.MemberGroupID]);
      assert.ok(Math.abs(paidGroup.PlanEndDate.getTime()-require('../src/billing/domain').addMonth(paidGroup.PlanStartDate).getTime())<1000);

      await pool.query("CREATE TRIGGER consent_failure BEFORE INSERT ON PrivacyConsent FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='consent test rollback'");
      try{await assert.rejects(signupWithConsent({...profile,mobileNumber:'9000000004',emailId:'rollback@example.invalid'},pool),/rollback/);}
      finally{await pool.query('DROP TRIGGER consent_failure');}
      assert.equal((await read("SELECT COUNT(*) n FROM UserMaster WHERE EmailID='rollback@example.invalid'"))[0].n,0);
      assert.equal((await read("SELECT COUNT(*) n FROM MemberGroupMaster WHERE GroupName='New User Group'"))[0].n,1);
    });
    await t.test('paid signup rolls back on consent failure and the verified receipt can be retried exactly once',async()=>{
      const billing=createBillingRepository(pool),id=randomUUID();
      await billing.createIntent({id,secret:'test',accountId:'b'.repeat(64),plan:{PlanID:3,PlanCode:'PREMIUM'},product:{productId:'premium',basePlanId:'monthly'},amount:79900,
        signup:{...profile,mobileNumber:'9000000007',emailId:'paid-consent@example.invalid'}});
      const receipt={provider:'PLAY',token:'test-paid-consent-token',orderId:'GPA.test-consent',paidAt:new Date()};
      await pool.query("CREATE TRIGGER paid_consent_failure BEFORE INSERT ON PrivacyConsent FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='paid consent rollback'");
      try{await assert.rejects(billing.apply(id,receipt),/rollback/);}
      finally{await pool.query('DROP TRIGGER paid_consent_failure');}
      assert.equal((await read("SELECT COUNT(*) n FROM UserMaster WHERE EmailID='paid-consent@example.invalid'"))[0].n,0);
      assert.equal((await read('SELECT COUNT(*) n FROM BillingPurchase WHERE IntentID=?',[id]))[0].n,0);
      const paid=await billing.apply(id,receipt);await billing.apply(id,receipt);
      assert.equal((await read('SELECT COUNT(*) n FROM PrivacyConsent WHERE UserID=?',[paid.UserID]))[0].n,1);
      assert.equal((await read('SELECT COUNT(*) n FROM BillingPurchase WHERE IntentID=?',[id]))[0].n,1);
    });
    await t.test('paid to free to paid restores remaining time without a payment, while refunds and expiry remain authoritative',async()=>{
      const billing=createBillingRepository(pool);
      const purchase=async suffix=>{
        const id=randomUUID();await billing.createIntent({id,secret:'test',accountId:'a'.repeat(64),userId:1,groupId:1,plan:{PlanID:3,PlanCode:'PREMIUM'},product:{productId:'premium',basePlanId:'monthly'},amount:79900});
        return billing.apply(id,{provider:'PLAY',token:`token-${suffix}`,orderId:`GPA.test-${suffix}`,paidAt:new Date()});
      };
      const original=await purchase('old');
      const [snapshot]=await read('SELECT PlanEndDate FROM MemberGroupMaster WHERE MemberGroupID=1');
      await assert.rejects(changeToFree(pool,1,1,{noticeVersion:d.POLICY_VERSION,planCode:'PREMIUM',planEndDate:'2000-01-01'}),e=>e.status===409);
      assert.equal((await read('SELECT PlanID FROM MemberGroupMaster WHERE MemberGroupID=1'))[0].PlanID,3);
      await changeToFree(pool,1,1,{noticeVersion:d.POLICY_VERSION,planCode:'PREMIUM',planEndDate:snapshot.PlanEndDate});
      assert.equal((await read('SELECT PlanID FROM MemberGroupMaster WHERE MemberGroupID=1'))[0].PlanID,1);
      assert.equal((await billing.latest(1)).PurchaseID,original.PurchaseID);
      const preserved=await resumablePaidAccess(pool,1);assert.equal(preserved.planId,3);assert.equal(preserved.expiresAt,snapshot.PlanEndDate.toISOString());
      await require('../src/billing/access').assertPaidFamilyWrite(pool,{UserID:1,RoleCode:'PTA'},1);
      const resumed=await Promise.all([resumePaidAccess(pool,1,3),resumePaidAccess(pool,1,3)]);
      assert.ok(resumed.some(r=>r.existing));
      assert.equal((await read('SELECT PlanEndDate FROM MemberGroupMaster WHERE MemberGroupID=1'))[0].PlanEndDate.toISOString(),snapshot.PlanEndDate.toISOString());
      assert.equal((await read('SELECT COUNT(*) n FROM BillingPurchase WHERE MemberGroupID=1'))[0].n,1);
      assert.equal((await read('SELECT COUNT(*) n FROM PlanChangeEvent'))[0].n,2);
      await changeToFree(pool,1,1,{noticeVersion:d.POLICY_VERSION,planCode:'PREMIUM',planEndDate:snapshot.PlanEndDate});
      await assert.rejects(resumePaidAccess(pool,2,3),e=>e.status===403);
      await assert.rejects(resumePaidAccess(pool,1,99),e=>e.status===409);
      const [oldPurchase]=await read('SELECT * FROM BillingPurchase WHERE PurchaseID=?',[original.PurchaseID]);
      await billing.revoke(oldPurchase);
      const afterRefund=await resumablePaidAccess(pool,1);
      assert.equal(afterRefund.expiresAt,'2030-01-01T00:00:00.000Z');
      await pool.query('UPDATE BillingAccessReset SET PreviousEndDate=UTC_TIMESTAMP()-INTERVAL 1 DAY WHERE MemberGroupID=1');
      assert.equal(await resumablePaidAccess(pool,1),null);
      await assert.rejects(resumePaidAccess(pool,1,3),e=>e.status===409);
      assert.equal((await read('SELECT PlanID FROM MemberGroupMaster WHERE MemberGroupID=1'))[0].PlanID,1);
      // Historical explicit forfeiture is not silently converted by the additive migration.
      await pool.query('UPDATE BillingAccessReset SET PreservePaidAccess=0 WHERE MemberGroupID=1');
      assert.equal(await resumablePaidAccess(pool,1),null);
      assert.equal((await read('SELECT ValueText FROM ReminderSentinel'))[0].ValueText,'Existing reminder unchanged');
    });
  }finally{
    if(before.privacy===undefined)delete process.env.PRIVACY_CONTROLS_ENABLED;else process.env.PRIVACY_CONTROLS_ENABLED=before.privacy;
    if(before.plan===undefined)delete process.env.PLAN_CONTROLS_ENABLED;else process.env.PLAN_CONTROLS_ENABLED=before.plan;
    if(before.billing===undefined)delete process.env.BILLING_INDIA_ENABLED;else process.env.BILLING_INDIA_ENABLED=before.billing;
    await pool.end();await admin.query(`DROP DATABASE IF EXISTS ${database}`);await admin.end();
  }
});
