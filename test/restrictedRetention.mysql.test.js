const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {execFileSync}=require('node:child_process'),{randomBytes,randomUUID}=require('node:crypto');
const mysql=require('mysql2/promise');
const {createRetentionCrypto}=require('../src/privacy/retentionCrypto');
const {retainedDelete,deferFileDeletion,journalPatch,context}=require('../src/privacy/restrictedRetention');
const {createRetentionMaintenance}=require('../src/privacy/retentionMaintenance');
const {createSecurityAudit}=require('../src/privacy/securityAudit');
const {makeRecoveryBundle,reconcileRecovery}=require('../src/privacy/recovery');
const {retainedVersion,versions}=require('../src/privacy/retainedVersion');
const {operateRetention}=require('../src/privacy/retentionOperations');
const {createAuthenticateSession}=require('../src/middlewares/session.middleware');
const socket=process.env.PRIVACY_TEST_SOCKET;

test('restricted retention, recovery and incident exercise on disposable synthetic databases',{skip:!socket},async t=>{
  assert.equal(socket,'/private/tmp/eldara-billing-test.sock');
  const name=`eldara_retention_test_${process.pid}`,clone=name+'_restore';
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'eldara-retention-drill-'));
  const admin=await mysql.createConnection({socketPath:socket,user:'root',multipleStatements:true});
  await admin.query(`CREATE DATABASE ${name}; CREATE DATABASE ${clone}`);
  const options={socketPath:socket,user:'root',timezone:'Z',dateStrings:true,multipleStatements:true};
  const pool=mysql.createPool({...options,database:name}),restored=mysql.createPool({...options,database:clone});
  const read=async(sql,args=[])=>(await pool.query(sql,args))[0];
  const keys=label=>createRetentionCrypto({current:label,keys:{[label]:randomBytes(32).toString('base64')}});
  const crypto=keys('care'),evidenceCrypto=keys('security');
  let now=Date.parse('2027-06-01T10:05:00Z'),eraseCalls=0,eraseSuccess=false;
  const config={enabled:true,crypto,evidenceCrypto,now,objectStoreFingerprint:'synthetic-store'};
  const objects=new Map(),store={put:async(key,body)=>objects.set(key,Buffer.from(body)),erase:async key=>objects.delete(key)};
  const service=createRetentionMaintenance(pool,{crypto,evidenceCrypto,store,clock:()=>now,
    eraseObjects:Object.assign(async()=>{eraseCalls++;if(!eraseSuccess)throw Error('synthetic provider outage');return {verified:true,objects:1};},{storeFingerprint:'synthetic-store'})});
  const importSql=(database,file)=>{const fd=fs.openSync(file,'r');try{execFileSync('/opt/homebrew/bin/mysql',['--no-defaults','--protocol=SOCKET',`--socket=${socket}`,'--user=root',database],{stdio:[fd,'pipe','pipe']});}finally{fs.closeSync(fd);}};
  try{
    const localSchema=path.join(root,'synthetic-schema.sql');
    fs.writeFileSync(localSchema,fs.readFileSync(path.resolve(__dirname,'../../ELDARADB/BACKUPS/2026-10-26-updated-schema/eldara_structure_and_stored_programs.sql'),'utf8')
      .replaceAll('DEFINER=`root`@`%`','DEFINER=`root`@`localhost`'),{mode:0o600});
    importSql(name,localSchema);
    for(const file of ['20261117_caretaker_workflow.sql','20261123_walking.sql','20261123_wellness.sql','20261125_WALKING_DAILY.sql',
      '2026-12-05-privacy-controls.sql','2026-12-05-privacy-fulfilment.sql','2026-12-05-restricted-retention.sql'])
      await pool.query(fs.readFileSync(path.resolve(__dirname,'../../ELDARADB/MIGRATIONS',file),'utf8'));
    await pool.query(fs.readFileSync(path.join(__dirname,'../migrations/20261026_morning_reminders.sql'),'utf8'));
    importSql(name,path.resolve(__dirname,'../../ELDARADB/MIGRATIONS/2026-12-06-monthly-legacy-signup.sql'));
    const [routine]=await read("SELECT ROUTINE_DEFINITION body FROM information_schema.ROUTINES WHERE ROUTINE_SCHEMA=DATABASE() AND ROUTINE_NAME='sp_user_signup'");
    assert.match(routine.body,/INTERVAL 1 MONTH/);assert.doesNotMatch(routine.body,/INTERVAL 1 YEAR/);
    const [monthBoundary]=await read("SELECT CONVERT_TZ(DATE_ADD(CONVERT_TZ('2030-01-31 20:00:00','+00:00','+05:30'),INTERVAL 1 MONTH),'+05:30','+00:00') expiry");
    assert.equal(monthBoundary.expiry,'2030-02-28 20:00:00');
    await pool.query(`SET FOREIGN_KEY_CHECKS=0;
      INSERT INTO UserStatusMaster(StatusID,StatusCode,StatusName,IsActive) VALUES(1,'ACTV','Active',1),(2,'INAC','Inactive',1);
      INSERT INTO UserMaster(UserID,FirstName,LastName,MobileNumber,EmailID,DOB,GenderID,StatusID,GeoMappingID,MemberGroupID)
      VALUES(1,'Synthetic','Owner','9000000001','owner@example.invalid','1980-01-01',1,1,1,1),(2,'Other','Person','9000000002','other@example.invalid','1980-01-01',1,1,1,1),
      (3,'Closed','Subject','9000000003','closed@example.invalid','1980-01-01',1,2,1,1);
      INSERT INTO UserDeviceInfo(DeviceID,UserID,DeviceUUID,PushToken) VALUES(1,1,'synthetic-device-1','synthetic-push-1'),(2,2,'synthetic-device-2','synthetic-push-2');
      INSERT INTO UserTokens(UserID,DeviceID,AccessToken,ExpiryOn,IsActive) VALUES(1,1,'synthetic-private-token','2030-01-01',1),(2,2,'synthetic-compromised-token','2030-01-01',1);
      INSERT INTO WalkingDailySnapshot(UserID,SnapshotDate,Steps,DistanceMeters,DistanceSource,UpdatedAtUTC) VALUES(1,'2027-05-20',100,60,'step-estimate','2027-05-20'),(2,'2027-06-01',200,120,'step-estimate','2027-06-01');
      INSERT INTO WellnessCheckIn(ID,PatronID,CheckInDate,Feeling,SleepQuality,Mood,PainLevel,Notes,EnteredByID,UpdatedByID,CreatedAt,UpdatedAt)
      VALUES(1,1,'2027-05-20','well','rested','calm',0,'synthetic-private-health-note',1,1,'2027-05-20','2027-05-20');
      INSERT INTO WellnessCheckInEdit(CheckInID,ChangedByID,ChangedAt,PreviousVersion,Snapshot) VALUES(1,1,'2027-05-20',1,'{"notes":"synthetic-private-edit"}');
      INSERT INTO filestorage(file_id,entity_type,entity_id,file_name,s3_key) VALUES(1,'pta',1,'synthetic-only.jpg','pta/1/synthetic-only.jpg');
      INSERT INTO RetentionCoverage(ID,StartedAt) VALUES(1,'2027-06-01 09:00:00');
      SET FOREIGN_KEY_CHECKS=1;`);
    await pool.query("INSERT INTO Vitals(VitalId,PatronId,Temperature) VALUES(1,1,36.5)");
    const oldHold=randomUUID(),holdPlan={action:'hold',expectedDatabase:name,subjectId:1,category:'CARE',reason:'Synthetic reviewed hold',evidenceReference:'synthetic:old-hold',actor:'test-operator',holdUntil:null,holdId:oldHold};
    await operateRetention(pool,holdPlan,{evidenceCrypto,clock:()=>now});
    const dump=path.join(root,'synthetic-backup.sql'),fd=fs.openSync(dump,'w',0o600);
    try{execFileSync('/opt/homebrew/bin/mysqldump',['--no-defaults','--protocol=SOCKET',`--socket=${socket}`,'--user=root','--single-transaction','--no-tablespaces','--set-gtid-purged=OFF','--routines','--skip-events',name],{stdio:['ignore',fd,'pipe']});}finally{fs.closeSync(fd);}
    await operateRetention(pool,{...holdPlan,action:'release-hold',evidenceReference:'synthetic:old-release'},{evidenceCrypto,clock:()=>now});
    await t.test('all retention field registries match the real migrated schema and ownership corrections survive recovery',async()=>{
      for(const table of Object.keys(versions))await retainedVersion(pool,{table,where:'1=0',mutate:async()=>({})},config);
      await retainedVersion(pool,{table:'Vitals',where:'VitalId=?',args:[1],mutate:db=>db.query('UPDATE Vitals SET PatronId=2,Temperature=37.2 WHERE VitalId=1')},config);
      await assert.rejects(operateRetention(pool,{...holdPlan,reason:'Conflicting new decision'},{evidenceCrypto,clock:()=>now}),/different decision/);
    });
    await t.test('ordinary deletion archives dependent history with separate keys and keeps another subject intact',async()=>{
      await retainedDelete(pool,{table:'WalkingDailySnapshot',where:'UserID=?',args:[1]},config);
      await retainedDelete(pool,{table:'WellnessCheckIn',where:'ID=? AND PatronID=?',args:[1,1]},config);
      assert.equal((await read('SELECT COUNT(*) n FROM RetentionArchive'))[0].n,4);
      assert.equal((await read('SELECT COUNT(*) n FROM WalkingDailySnapshot WHERE UserID=2'))[0].n,1);
      assert.equal((await read('SELECT COUNT(*) n FROM WellnessCheckInEdit'))[0].n,0);
      const archives=await read('SELECT * FROM RetentionArchive');
      assert.equal(JSON.stringify(archives).includes('synthetic-private-health-note'),false);
      const health=archives.find(a=>a.EntityTable==='WellnessCheckIn');
      assert.equal(crypto.open(health.PayloadEnvelope,context('CARE',health.ArchiveID)).row.Notes,'synthetic-private-health-note');
      assert.throws(()=>evidenceCrypto.open(health.PayloadEnvelope,context('CARE',health.ArchiveID)));
    });
    await t.test('archive persistence failure rolls back primary deletion and creates no false evidence',async()=>{
      await pool.query("CREATE TRIGGER retention_failure BEFORE INSERT ON RetentionArchive FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='synthetic archive outage'");
      const before=(await read('SELECT COUNT(*) n FROM PrivacyEvidenceOutbox'))[0].n;
      try{await assert.rejects(retainedDelete(pool,{table:'WalkingDailySnapshot',where:'UserID=?',args:[2]},config),/archive outage/);}
      finally{await pool.query('DROP TRIGGER retention_failure');}
      assert.equal((await read('SELECT COUNT(*) n FROM WalkingDailySnapshot WHERE UserID=2'))[0].n,1);
      assert.equal((await read('SELECT COUNT(*) n FROM PrivacyEvidenceOutbox'))[0].n,before);
    });
    await t.test('profile rectification retains only permitted old fields and replays the corrected value after restore',async()=>{
      await retainedVersion(pool,{table:'UserMaster',where:'UserID=?',args:[1],
        mutate:db=>db.query("UPDATE UserMaster SET FirstName='Updated' WHERE UserID=1")},config);
      const [row]=await read("SELECT * FROM RetentionArchive WHERE EntityTable='UserMaster'");
      const old=crypto.open(row.PayloadEnvelope,context('CARE',row.ArchiveID)).row;
      assert.equal(old.FirstName,'Synthetic');assert.equal(old.AccessToken,undefined);
    });
    await t.test('file removal hides metadata immediately while preserving the object job until the legal floor',async()=>{
      const {requireVisibleFile}=require('../src/privacy/fileVisibility');
      await requireVisibleFile(pool,'pta/1/synthetic-only.jpg',{fileId:1});
      assert.equal(await deferFileDeletion(pool,1,1,config),true);
      await assert.rejects(requireVisibleFile(pool,'pta/1/synthetic-only.jpg',{fileId:1}),error=>error.status===404);
      assert.equal((await read('SELECT is_deleted FROM filestorage WHERE file_id=1'))[0].is_deleted,1);
      assert.equal((await service.purgeFiles()).purged,0);assert.equal(eraseCalls,0);
      await journalPatch(pool,{table:'UserMaster',where:'UserID=?',args:[1],mutate:db=>db.query('CALL sp_remove_account(?)',[1])},config);
    });
    const hold=randomUUID();
    await pool.query("INSERT INTO RetentionHold(HoldID,SubjectID,Category,Reason,EvidenceReference,Actor,CreatedAt) VALUES(?,1,'CARE','Synthetic legal hold','synthetic:hold','test-operator','2027-06-01')",[hold]);
    await t.test('security events contain no request body, query, bearer token or health response',async()=>{
      const audit=createSecurityAudit(pool,{enabled:true,crypto:evidenceCrypto,clock:()=>now});
      const {EventEmitter}=require('node:events'),res=new EventEmitter();res.statusCode=401;
      await audit.middleware({route:{path:'/auth/login'},baseUrl:'/api',method:'POST',socket:{remoteAddress:'127.0.0.1'},
        headers:{authorization:'Bearer synthetic-private-token'},query:{otp:'synthetic-otp'},body:{notes:'synthetic-private-health-note'}},res,()=>{});
      res.emit('finish');await audit.drain();assert.equal(audit.state().failures,0);
      const [row]=await read("SELECT * FROM PrivacyEvidenceOutbox WHERE Kind='SECURITY' ORDER BY Sequence DESC LIMIT 1");
      const payload=evidenceCrypto.open(row.PayloadEnvelope,context('SECURITY',row.EventID)).data;
      assert.equal(payload.route,'/api/auth/login');assert.equal(/synthetic-otp|private-token|private-health/.test(JSON.stringify(payload)),false);
    });
    await t.test('synthetic incident containment revokes the exposed session without disabling another account',async()=>{
      const started=performance.now(),authenticate=createAuthenticateSession(pool,{retentionEnabled:()=>false});
      const check=async token=>{let allowed=false,status=200;await authenticate({headers:{authorization:'Bearer '+token}},
        {status(code){status=code;return this;},json(){return this;}},error=>{if(error)throw error;allowed=true;});return {allowed,status};};
      assert.equal((await check('synthetic-compromised-token')).allowed,true);
      const result=await operateRetention(pool,{action:'revoke-access',expectedDatabase:name,subjectId:2,actor:'test-operator',evidenceReference:'synthetic:incident-1'},{evidenceCrypto,clock:()=>now});
      assert.equal(result.accountDeactivated,false);assert.deepEqual(await check('synthetic-compromised-token'),{allowed:false,status:401});
      assert.equal((await read('SELECT StatusID FROM UserMaster WHERE UserID=2'))[0].StatusID,1);
      assert.equal((await read('SELECT PushToken FROM UserDeviceInfo WHERE UserID=2'))[0].PushToken,null);
      const elapsedMs=Math.round(performance.now()-started);assert.ok(elapsedMs<10000);
      t.diagnostic(JSON.stringify({exercise:'synthetic-session-containment',elapsedMs,exposedTokenDenied:true,externalNoticesSent:false}));
    });
    let bundle;
    const plan={backupAt:'2027-06-01T10:00:00Z',cutoffAt:'2027-06-01T10:05:00Z',writersStoppedEvidence:'synthetic:isolated-writers-stopped'};
    await t.test('a real synthetic SQL backup is restored and reconciled without resurrecting deleted records',async()=>{
      await assert.rejects(makeRecoveryBundle(pool,plan,{evidenceCrypto,clock:()=>now}),/independent erasure journal/);
      while((await service.publish()).published){}
      for(const body of objects.values())assert.equal(body.toString().includes('synthetic-private-health-note'),false);
      bundle=await makeRecoveryBundle(pool,plan,{evidenceCrypto,clock:()=>now});
      assert.equal(JSON.stringify(bundle).includes('synthetic-private-health-note'),false);
      importSql(clone,dump);
      const restorePlan={expectedDatabase:clone,isolatedTarget:true,writersStoppedEvidence:'synthetic:restore-network-disabled',evidenceReference:'synthetic:recovery-review'};
      const result=await reconcileRecovery(restored,bundle,restorePlan,{crypto,evidenceCrypto,clock:()=>now});
      assert.equal(result.normalServiceResumed,false);
      assert.equal((await restored.query('SELECT COUNT(*) n FROM WalkingDailySnapshot WHERE UserID=1'))[0][0].n,0);
      assert.equal((await restored.query('SELECT COUNT(*) n FROM WalkingDailySnapshot WHERE UserID=2'))[0][0].n,1);
      assert.equal((await restored.query('SELECT COUNT(*) n FROM RetentionArchive'))[0][0].n,5);
      assert.equal((await restored.query('SELECT COUNT(*) n FROM RetainedObject'))[0][0].n,1);
      assert.equal((await restored.query('SELECT StatusID FROM UserMaster WHERE UserID=1'))[0][0].StatusID,2);
      assert.equal((await restored.query('SELECT FirstName FROM UserMaster WHERE UserID=1'))[0][0].FirstName,'Updated');
      assert.equal((await restored.query('SELECT IsActive+0 value FROM UserTokens WHERE UserID=1'))[0][0].value,0);
      assert.equal((await restored.query('SELECT PatronId FROM Vitals WHERE VitalId=1'))[0][0].PatronId,2);
      assert.ok((await restored.query('SELECT ReleasedAt FROM RetentionHold WHERE HoldID=?',[oldHold]))[0][0].ReleasedAt);
      assert.equal((await restored.query('SELECT IsActive+0 value FROM UserTokens WHERE UserID=2'))[0][0].value,0);
      assert.equal((await reconcileRecovery(restored,bundle,restorePlan,{crypto,evidenceCrypto,clock:()=>now})).existing,true);
      await assert.rejects(reconcileRecovery(restored,bundle,{...restorePlan,expectedDatabase:'wrong_target'},{crypto,evidenceCrypto}),/target/);
    });
    await t.test('legal holds block expiry; provider failure does not claim erasure; released copies expire safely',async()=>{
      now=Date.parse('2028-06-02T10:00:00Z');
      assert.equal((await service.purgeArchives()).purged,0);assert.equal((await service.purgeFiles()).purged,0);
      await pool.query('UPDATE RetentionHold SET ReleasedAt=?,ReleaseEvidenceReference=? WHERE HoldID=?',['2028-06-02','synthetic:hold-released',hold]);
      assert.equal((await service.purgeArchives()).purged,5);
      await assert.rejects(service.purgeFiles(),/provider outage/);
      assert.equal((await read('SELECT PurgedAt FROM RetainedObject'))[0].PurgedAt,null);
      eraseSuccess=true;assert.equal((await service.purgeFiles()).purged,1);
      assert.equal((await read('SELECT COUNT(*) n FROM filestorage WHERE file_id=1'))[0].n,0);
      assert.ok((await service.purgeEvidence()).purged>=1);
    });
    await t.test('closed-case evidence needs purpose end, inactivity, elapsed calendar year and no open case',async()=>{
      await pool.query("INSERT INTO PrivacyProcessingEnd(SubjectID,PurposeEndedAt,EvidenceReference) VALUES(3,'2027-01-01','synthetic:purpose-ended')");
      const id=randomUUID();
      await pool.query("INSERT INTO PrivacyRequest(RequestID,UserID,ClientKey,RequestType,RequestDetails,PayloadHash,State,CreatedAt,UpdatedAt) VALUES(?,3,'closed-case','DELETION','synthetic private case',REPEAT('a',64),'IN_REVIEW','2027-01-01','2027-01-01')",[id]);
      assert.equal((await service.purgeClosedEvidence()).purged,0);
      await pool.query("UPDATE PrivacyRequest SET State='COMPLETED' WHERE RequestID=?",[id]);
      assert.equal((await service.purgeClosedEvidence()).purged,1);
      assert.equal((await read('SELECT COUNT(*) n FROM PrivacyRequest WHERE UserID=3'))[0].n,0);
      assert.equal((await service.purgeCompletedJobs()).purged,0);
      now=Date.parse('2029-06-03T10:00:00Z');
      assert.equal((await service.purgeCompletedJobs()).purged,1);
      assert.equal((await read('SELECT COUNT(*) n FROM RetainedObject'))[0].n,0);
    });
  }finally{
    await pool.end();await restored.end();await admin.query(`DROP DATABASE ${name}; DROP DATABASE ${clone}`);await admin.end();
    fs.rmSync(root,{recursive:true,force:true});
  }
});
