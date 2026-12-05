const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const {execFileSync}=require('node:child_process');
const mysql=require('mysql2/promise');
const {createPrivacyRepository}=require('../src/privacy/repository');
const {createPrivacyOperations}=require('../src/privacy/operations');
const {createPrivacyFulfilment}=require('../src/privacy/fulfilment');
const d=require('../src/privacy/domain');
const socket=process.env.PRIVACY_TEST_SOCKET;

test('reviewed privacy fulfilment on the complete schema with synthetic users',{skip:!socket},async t=>{
  assert.equal(socket,'/private/tmp/eldara-billing-test.sock');
  const database=`eldara_fulfilment_test_${process.pid}`;
  const admin=await mysql.createConnection({socketPath:socket,user:'root',multipleStatements:true});
  await admin.query(`CREATE DATABASE ${database}`);
  const pool=mysql.createPool({socketPath:socket,user:'root',database,timezone:'Z',multipleStatements:true});
  const read=async(sql,args=[])=>(await pool.query(sql,args))[0];
  try{
    const schema=path.resolve(__dirname,'../../ELDARADB/BACKUPS/2026-10-26-updated-schema/eldara_structure_and_stored_programs.sql');
    const fd=fs.openSync(schema,'r');
    try{execFileSync('/opt/homebrew/bin/mysql',['--protocol=SOCKET',`--socket=${socket}`,'--user=root',database],{stdio:[fd,'pipe','pipe']});}finally{fs.closeSync(fd);}
    for(const migration of ['20261117_caretaker_workflow.sql','20261123_walking.sql','20261123_wellness.sql','20261125_WALKING_DAILY.sql','2026-12-05-privacy-controls.sql','2026-12-05-privacy-fulfilment.sql'])
      await pool.query(fs.readFileSync(path.resolve(__dirname,'../../ELDARADB/MIGRATIONS',migration),'utf8'));
    await pool.query(`SET FOREIGN_KEY_CHECKS=0;
      INSERT INTO UserStatusMaster(StatusID,StatusCode,StatusName,IsActive) VALUES(5,'DELT','Deleted',1),(1,'ACTV','Active',1);
      INSERT INTO UserMaster(UserID,FirstName,LastName,MobileNumber,EmailID,DOB,GenderID,StatusID,GeoMappingID,MemberGroupID)
        VALUES(1,'Synthetic','Owner','9000000001','owner@example.invalid','1980-01-01',1,1,1,1),
        (2,'Other','Person','9000000002','other@example.invalid','1980-01-01',1,1,1,1);
      INSERT INTO UserDeviceInfo(DeviceID,UserID,DeviceUUID,PushToken) VALUES(1,1,'test-phone-owner','secret-push-owner'),(2,2,'test-phone-other','secret-push-other');
      INSERT INTO UserTokens(UserID,DeviceID,AccessToken,ExpiryOn,IsActive) VALUES(1,1,'secret-owner-token','2030-01-01',1),(2,2,'secret-other-token','2030-01-01',1);
      INSERT INTO WalkingGoal(UserID,UpdatedAt) VALUES(1,UTC_TIMESTAMP(3)),(2,UTC_TIMESTAMP(3));
      INSERT INTO WalkingDailySnapshot(UserID,SnapshotDate,Steps,DistanceMeters,DistanceSource,UpdatedAtUTC) VALUES(1,'2026-12-05',123,80,'step-estimate',UTC_TIMESTAMP(3)),(2,'2026-12-05',456,300,'step-estimate',UTC_TIMESTAMP(3));
      SET FOREIGN_KEY_CHECKS=1;`);
    const r=createPrivacyRepository(pool),ops=createPrivacyOperations(pool),service=createPrivacyFulfilment(pool);
    let key=0;
    const approved=async(type,actions,retention={reviewed:true,evidenceReference:'synthetic-retention-review',eraseNotBefore:'2000-01-01T00:00:00Z'},extraDecision={})=>{
      const request=await r.submit(1,d.request({type,details:'Synthetic reviewed privacy case',clientKey:`synthetic-case-${++key}`}));
      await ops.transition(request.id,{actor:'authorised-test-operator',version:1,state:'IN_REVIEW',response:'Reviewing the synthetic case.'});
      await ops.transition(request.id,{actor:'authorised-test-operator',version:2,state:'APPROVED',identityVerified:true,evidenceReference:'synthetic-identity-check',response:'Approved the specific scope.',decision:{scope:'Own subject only; other people excluded',approvedActions:actions,retentionReview:retention,...extraDecision}});
      return request.id;
    };
    const execution=async(id,scope,extra={})=>{
      const plan=await service.preview(id,scope);
      return service.execute(id,{actor:'authorised-test-operator',executionApproved:true,scope,version:3,clientKey:`execution-key-${++key}`,planHash:plan.planHash,processingStoppedEvidence:'synthetic-in-flight-drain-check',...extra});
    };
    await t.test('preview returns counts/hashes only and never changes account access or exposes records',async()=>{
      const id=await approved('DELETION',['REVOKE_ACCOUNT_ACCESS']);
      const plan=await service.preview(id,'REVOKE_ACCOUNT_ACCESS');
      assert.equal(plan.subjectActive,true);assert.equal(plan.counts.find(c=>c.table==='UserTokens').rows,1);
      assert.doesNotMatch(JSON.stringify(plan),/secret-owner-token|owner@example|secret-push/);
      assert.equal((await read('SELECT StatusID FROM UserMaster WHERE UserID=1'))[0].StatusID,1);
    });
    await t.test('execution rejects missing scope approval, active-account erasure and future legal holds',async()=>{
      const none=await approved('DELETION',[]);
      await assert.rejects(execution(none,'ERASE_PERSONAL_WALKING'),e=>e.status===403);
      const active=await approved('DELETION',['ERASE_PERSONAL_WALKING']);
      await assert.rejects(execution(active,'ERASE_PERSONAL_WALKING'),/Revoke this account/);
      const held=await approved('DELETION',['ERASE_PERSONAL_WALKING'],{reviewed:true,evidenceReference:'future-hold',eraseNotBefore:'2099-01-01T00:00:00Z'});
      await assert.rejects(execution(held,'ERASE_PERSONAL_WALKING'),/retention review/);
      assert.equal((await read('SELECT COUNT(*) n FROM WalkingDailySnapshot WHERE UserID=1'))[0].n,1);
    });
    await t.test('approved access revocation removes only the subject tokens and devices',async()=>{
      const id=await approved('DELETION',['REVOKE_ACCOUNT_ACCESS']);
      const result=await execution(id,'REVOKE_ACCOUNT_ACCESS');
      assert.equal(result.requestCompleted,false);
      assert.equal((await read('SELECT StatusID FROM UserMaster WHERE UserID=1'))[0].StatusID,5);
      assert.equal((await read('SELECT COUNT(*) n FROM UserTokens WHERE UserID=1'))[0].n,0);
      assert.equal((await read('SELECT COUNT(*) n FROM UserDeviceInfo WHERE UserID=1'))[0].n,0);
      assert.equal((await read('SELECT COUNT(*) n FROM UserTokens WHERE UserID=2'))[0].n,1);
      assert.equal((await read('SELECT StatusID FROM UserMaster WHERE UserID=2'))[0].StatusID,1);
    });
    await t.test('an elapsed operator date cannot override a longer lawful hold or produce an execution claim',async()=>{
      const id=await approved('DELETION',['ERASE_PERSONAL_WALKING'],{reviewed:true,evidenceReference:'retention-check',
        eraseNotBefore:'2000-01-01T00:00:00Z',lawfulHolds:[{reason:'Synthetic lawful investigation hold',
          evidenceReference:'restricted:legal-1',until:'2099-01-01T00:00:00Z'}]});
      await assert.rejects(execution(id,'ERASE_PERSONAL_WALKING'),/minimum or hold/);
      assert.equal((await read('SELECT COUNT(*) n FROM WalkingDailySnapshot WHERE UserID=1'))[0].n,1);
      assert.equal((await read('SELECT COUNT(*) n FROM PrivacyFulfilment WHERE RequestID=?',[id]))[0].n,0);
    });
    await t.test('erasure rejects stale previews, removes owned history and is retry-safe without completing the case',async()=>{
      const id=await approved('DELETION',['ERASE_PERSONAL_WALKING']);
      const plan=await service.preview(id,'ERASE_PERSONAL_WALKING');
      await pool.query('UPDATE WalkingDailySnapshot SET Steps=200 WHERE UserID=1');
      const input={actor:'authorised-test-operator',executionApproved:true,scope:'ERASE_PERSONAL_WALKING',version:3,clientKey:'walking-erase-retry',planHash:plan.planHash,processingStoppedEvidence:'synthetic-drain-check'};
      await assert.rejects(service.execute(id,input),/Records changed/);
      const fresh=await service.preview(id,input.scope);input.planHash=fresh.planHash;
      const result=await service.execute(id,input),retry=await service.execute(id,input);
      assert.equal(result.executionId,retry.executionId);assert.equal(retry.existing,true);assert.equal(result.requestCompleted,false);
      assert.equal((await read('SELECT COUNT(*) n FROM WalkingDailySnapshot WHERE UserID=1'))[0].n,0);
      assert.equal((await read('SELECT COUNT(*) n FROM WalkingDailySnapshot WHERE UserID=2'))[0].n,1);
      assert.equal((await r.getRequest(1,id)).State,'APPROVED');
    });
    await t.test('a failed erase transaction restores already removed rows and leaves no execution claim',async()=>{
      await pool.query("INSERT INTO WalkingGoal(UserID,UpdatedAt) VALUES(1,UTC_TIMESTAMP(3)); INSERT INTO WalkingDailySnapshot(UserID,SnapshotDate,Steps,DistanceMeters,DistanceSource,UpdatedAtUTC) VALUES(1,'2026-12-05',100,60,'step-estimate',UTC_TIMESTAMP(3)); CREATE TRIGGER erasure_failure BEFORE DELETE ON WalkingGoal FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='synthetic erase rollback'");
      const id=await approved('DELETION',['ERASE_PERSONAL_WALKING']);
      try{await assert.rejects(execution(id,'ERASE_PERSONAL_WALKING'),/rollback/);}finally{await pool.query('DROP TRIGGER erasure_failure');}
      assert.equal((await read('SELECT COUNT(*) n FROM WalkingDailySnapshot WHERE UserID=1'))[0].n,1);
      assert.equal((await read('SELECT COUNT(*) n FROM PrivacyFulfilment WHERE RequestID=?',[id]))[0].n,0);
    });
    await t.test('identity redaction clears contact/DOB/address but preserves another family member and case evidence',async()=>{
      const id=await approved('DELETION',['REDACT_ACCOUNT_IDENTITY']);
      await execution(id,'REDACT_ACCOUNT_IDENTITY');
      const [owner]=await read('SELECT * FROM UserMaster WHERE UserID=1');
      for(const field of ['EmailID','MobileNumber','DOB','GenderID','GeoMappingID'])assert.equal(owner[field],null);
      assert.equal(owner.FirstName,'Deleted');
      assert.equal((await read('SELECT FirstName FROM UserMaster WHERE UserID=2'))[0].FirstName,'Other');
      assert.equal((await r.getRequest(1,id)).State,'APPROVED');
    });
    await t.test('wellness erasure includes edit history while preserving another patron',async()=>{
      await pool.query(`INSERT INTO WellnessCheckIn(ID,PatronID,CheckInDate,Feeling,SleepQuality,Mood,PainLevel,EnteredByID,UpdatedByID,CreatedAt,UpdatedAt)
        VALUES(1,1,'2026-12-05','well','rested','calm',0,1,1,UTC_TIMESTAMP(3),UTC_TIMESTAMP(3)),
        (2,2,'2026-12-05','well','rested','calm',0,2,2,UTC_TIMESTAMP(3),UTC_TIMESTAMP(3));
        INSERT INTO WellnessCheckInEdit(CheckInID,ChangedByID,ChangedAt,PreviousVersion,Snapshot) VALUES(1,1,UTC_TIMESTAMP(3),1,'{}');
        INSERT INTO WellnessAssistance(PatronID,RequestedByID,UpdatedByID,Category,Description,CreatedAt,UpdatedAt)
        VALUES(1,1,1,'other','synthetic own assistance',UTC_TIMESTAMP(3),UTC_TIMESTAMP(3)),(2,2,2,'other','synthetic other assistance',UTC_TIMESTAMP(3),UTC_TIMESTAMP(3));`);
      const id=await approved('DELETION',['ERASE_PERSONAL_WELLNESS']);await execution(id,'ERASE_PERSONAL_WELLNESS');
      assert.equal((await read('SELECT COUNT(*) n FROM WellnessCheckInEdit WHERE CheckInID=1'))[0].n,0);
      assert.equal((await read('SELECT COUNT(*) n FROM WellnessCheckIn WHERE PatronID=1'))[0].n,0);
      assert.equal((await read('SELECT COUNT(*) n FROM WellnessAssistance WHERE PatronID=1'))[0].n,0);
      assert.equal((await read('SELECT COUNT(*) n FROM WellnessCheckIn WHERE PatronID=2'))[0].n,1);
      assert.equal((await read('SELECT COUNT(*) n FROM WellnessAssistance WHERE PatronID=2'))[0].n,1);
    });
    await t.test('medical erasure blocks unresolved files and deletes records in dependency order for the subject only',async()=>{
      await pool.query(`SET FOREIGN_KEY_CHECKS=0;
        INSERT INTO MedicineMaster(MedicineId,PatronId,MedicineName,MedicineTypeId,FromDate,ToDate,TimeZone,FileId)
        VALUES(1,1,'Synthetic own medicine',1,'2026-12-01','2026-12-31','Asia/Kolkata',123),(2,2,'Synthetic other medicine',1,'2026-12-01','2026-12-31','Asia/Kolkata',NULL);
        INSERT INTO MedicineSchedule(ScheduleId,MedicineId,PatronId,ScheduleDate,IntakeTime,IntakeTypeId,TimeZone)
        VALUES(1,1,1,'2026-12-05','08:00',1,'Asia/Kolkata'),(2,2,2,'2026-12-05','08:00',1,'Asia/Kolkata');
        INSERT INTO MedicineIntakeLog(ScheduleId,Status,Notes,UpdatedUserId) VALUES(1,1,'own sensitive note',1),(2,1,'other sensitive note',2);
        INSERT INTO MedicineScheduleLog(ScheduleId,Status) VALUES(1,1),(2,1);
        INSERT INTO MedicineOCRData(MedicineId,OCRRawJson) VALUES(1,'{}'),(2,'{}');
        INSERT INTO Vitals(PatronId,Pulse) VALUES(1,70),(2,80);
        INSERT INTO DoctorAppointment(PatronId,AppointmentDate,AppointmentTime,DoctorName,StatusId,CreatedBy)
        VALUES(1,'2026-12-05','08:00','Synthetic own doctor',1,1),(2,'2026-12-05','08:00','Synthetic other doctor',1,2);
        INSERT INTO DailyActivity(UserId,ActivityDate,ActivityTime,CategoryId,ActivityDescription) VALUES(1,'2026-12-05','08:00',1,'own activity'),(2,'2026-12-05','08:00',1,'other activity');
        SET FOREIGN_KEY_CHECKS=1;`);
      const id=await approved('DELETION',['ERASE_SELF_HEALTH_RECORDS']);
      await assert.rejects(execution(id,'ERASE_SELF_HEALTH_RECORDS'),/object-storage/);
      assert.equal((await read('SELECT COUNT(*) n FROM MedicineMaster WHERE PatronId=1'))[0].n,1);
      // A separate, verified file operation would precede clearing the reference.
      await pool.query('UPDATE MedicineMaster SET FileId=NULL WHERE MedicineId=1');
      await execution(id,'ERASE_SELF_HEALTH_RECORDS');
      assert.equal((await read('SELECT COUNT(*) n FROM MedicineMaster WHERE PatronId=1'))[0].n,0);
      assert.equal((await read('SELECT COUNT(*) n FROM MedicineIntakeLog WHERE ScheduleId=1'))[0].n,0);
      assert.equal((await read('SELECT COUNT(*) n FROM MedicineOCRData WHERE MedicineId=1'))[0].n,0);
      assert.equal((await read('SELECT COUNT(*) n FROM Vitals WHERE PatronId=1'))[0].n,0);
      assert.equal((await read('SELECT COUNT(*) n FROM DailyActivity WHERE UserId=1'))[0].n,0);
      assert.equal((await read('SELECT COUNT(*) n FROM DoctorAppointment WHERE PatronId=1'))[0].n,0);
      assert.equal((await read('SELECT COUNT(*) n FROM MedicineMaster WHERE PatronId=2'))[0].n,1);
      assert.equal((await read('SELECT COUNT(*) n FROM MedicineIntakeLog WHERE ScheduleId=2'))[0].n,1);
      assert.equal((await read('SELECT COUNT(*) n FROM Vitals WHERE PatronId=2'))[0].n,1);
      assert.equal((await read('SELECT COUNT(*) n FROM DoctorAppointment WHERE PatronId=2'))[0].n,1);
    });
    await t.test('a reviewed analytics withdrawal changes the real preference and writes an audit event',async()=>{
      const id=await approved('WITHDRAWAL',['WITHDRAW_OPTIONAL_ANALYTICS']);
      await r.preference(1,true,'analytics-test-choice',0);
      await execution(id,'WITHDRAW_OPTIONAL_ANALYTICS');
      assert.equal((await r.summary(1)).analyticsEnabled,false);
      assert.equal((await read("SELECT COUNT(*) n FROM PrivacyPreferenceEvent WHERE UserID=1 AND ClientKey LIKE 'case:%'"))[0].n,1);
    });
    await t.test('file erasure preserves shared objects and keeps metadata retryable after a provider failure',async()=>{
      await pool.query(`INSERT INTO filestorage(file_id,entity_type,entity_id,file_name,s3_key) VALUES
        (10,'pta',1,'own.jpg','pta/1/own.jpg'),(11,'pta',2,'other.jpg','pta/2/other.jpg');
        UPDATE MedicineMaster SET FileId=10 WHERE MedicineId=2;`);
      let calls=0,failOnce=true;
      const erase=async({userId,files})=>{
        calls++;assert.equal(Number(userId),1);assert.deepEqual(files.map(f=>f.s3_key),['pta/1/own.jpg']);
        if(failOnce){failOnce=false;throw Error('synthetic provider outage');}
        return {verified:true,objects:1,removedVersions:2};
      };
      erase.storeFingerprint='a'.repeat(64);
      const fileService=createPrivacyFulfilment(pool,{eraseOwnedObjects:erase});
      const id=await approved('DELETION',['ERASE_OWNED_FILES'],undefined,{objectStoreFingerprint:erase.storeFingerprint});
      const run=async()=>{
        const plan=await fileService.preview(id,'ERASE_OWNED_FILES');
        return fileService.execute(id,{actor:'authorised-test-operator',executionApproved:true,scope:'ERASE_OWNED_FILES',version:3,clientKey:'file-erase-retry-key',planHash:plan.planHash,processingStoppedEvidence:'synthetic-drain-check'});
      };
      await assert.rejects(run(),/Shared object/);assert.equal(calls,0);
      await pool.query('UPDATE MedicineMaster SET FileId=NULL WHERE MedicineId=2');
      await assert.rejects(run(),/Some objects may already/);
      assert.equal((await read('SELECT COUNT(*) n FROM filestorage WHERE file_id=10'))[0].n,1);
      const result=await run();assert.equal(result.requestCompleted,false);assert.equal(result.verifiedDatabaseScope,true);
      assert.equal((await read('SELECT COUNT(*) n FROM filestorage WHERE file_id=10'))[0].n,0);
      assert.equal((await read('SELECT COUNT(*) n FROM filestorage WHERE file_id=11'))[0].n,1);
      assert.doesNotMatch(JSON.stringify(result),/own\.jpg|other\.jpg/);
    });
  }finally{await pool.end();await admin.query(`DROP DATABASE IF EXISTS ${database}`);await admin.end();}
});
