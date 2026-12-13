const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const mysql=require('mysql2/promise');
const {createFacialScanService,ALGORITHM_VERSION}=require('../src/services/facialScan.service');
const {createFacialScanRouter}=require('../src/routes/facialScan.routes');
const {createAuthenticateSession}=require('../src/middlewares/session.middleware');
const socketPath=process.env.FACIAL_SCAN_TEST_SOCKET;

test('personal facial-scan history against isolated MySQL',{skip:!socketPath},async t=>{
  const database=`facial_scan_test_${process.pid}`;
  const connection=await mysql.createConnection({socketPath,user:'root',multipleStatements:true});
  let pool;
  try{
    await connection.query(`CREATE DATABASE ${database}`);await connection.changeUser({database});
    await connection.query(`CREATE TABLE UserMaster(UserID BIGINT PRIMARY KEY,StatusID INT);
      CREATE TABLE RoleMaster(RoleID INT PRIMARY KEY,RoleCode VARCHAR(20));
      CREATE TABLE UserRoleMapping(UserID BIGINT,RoleID INT,IsActive INT);
      CREATE TABLE UserTokens(UserID BIGINT,AccessToken VARCHAR(30),IsActive BOOL);
      INSERT INTO UserMaster VALUES(1,1),(2,1),(3,1),(4,0);
      INSERT INTO RoleMaster VALUES(1,'PTA'),(2,'PT'),(3,'CT');
      INSERT INTO UserRoleMapping VALUES(1,1,1),(2,2,1),(3,3,1),(4,2,1);
      INSERT INTO UserTokens VALUES(1,'admin',1),(2,'patron',1),(3,'caretaker',1),(4,'inactive',1),(2,'expired',0);`);
    const migration=fs.readFileSync(path.join(__dirname,'../migrations/20261213_personal_facial_scans.sql'),'utf8');
    assert.equal(migration,fs.readFileSync(path.join(__dirname,'../../ELDARADB/MIGRATIONS/2026-12-13-personal-facial-scans.sql'),'utf8'));
    await connection.query(migration);await connection.query(migration);
    const retentionMigration=fs.readFileSync(path.join(__dirname,'../migrations/20261213_facial_scan_retention.sql'),'utf8');
    assert.equal(retentionMigration,fs.readFileSync(path.join(__dirname,'../../ELDARADB/MIGRATIONS/2026-12-13-facial-scan-retention.sql'),'utf8'));
    await connection.query(retentionMigration);
    pool=mysql.createPool({socketPath,user:'root',database,connectionLimit:4});
    let now=new Date('2026-12-13T18:35:00.123Z');
    const service=createFacialScanService({pool,clock:()=>now});
    const router=createFacialScanRouter({service,authenticate:createAuthenticateSession(pool,{retentionEnabled:()=>false})});
    const request=(token,method='GET',body,suffix='')=>new Promise((resolve,reject)=>{
      const url='/me/results'+suffix;
      const req={url,method,body,headers:token?{authorization:'Bearer '+token}:{},query:Object.fromEntries(new URL(url,'http://scan.test').searchParams)};
      const headers={};const res={statusCode:200,set(k,v){headers[k]=v;return this;},status(s){this.statusCode=s;return this;},json(value){resolve({status:this.statusCode,value,headers});}};
      router.handle(req,res,error=>error?reject(error):resolve({status:404}));
    });
    const body=(clientId,extra={})=>({clientId,pulseRate:72,respiratoryRate:15,heartRateVariability:48.25,
      relaxationIndicator:'Relaxed pattern',quality:'Good',qualityScore:90,algorithmVersion:ALGORITHM_VERSION,
      scanCompletedAt:'2026-12-13T18:34:30.000Z',...extra});
    const user={UserID:2,RoleCode:'PT'};
    await t.test('normal session middleware rejects missing, inactive and expired logins',async()=>{
      for(const token of [null,'wrong','inactive','expired']){
        assert.equal((await request(token)).status,401);
        assert.equal((await request(token,'POST',body('blocked-scan-0001'))).status,401);
      }
      assert.equal((await request('patron')).headers['Cache-Control'],'no-store');
    });
    await t.test('owner IDs, photos, videos and raw samples cannot enter a saved result',async()=>{
      for(const extra of [{userId:1},{patronId:1},{recordedAt:'2020-01-01'},{photo:'image'},{video:'file'},{rgbSamples:[]},{frames:[]}]){
        assert.equal((await request('patron','POST',body('spoofed-scan-0001',extra))).status,400);
      }
      for(const suffix of ['?userId=1','?patronId=1','?cursor=bad'])assert.equal((await request('patron','GET',undefined,suffix)).status,400);
      assert.equal((await request('patron','POST',body('spoofed-scan-0002'),'?userId=1')).status,400);
      const [[r]]=await connection.query('SELECT COUNT(*) n FROM FacialScanResult');assert.equal(Number(r.n),0);
      const [columns]=await connection.query("SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='FacialScanResult'");
      assert.ok(columns.every(c=>!/image|photo|video|frame|sample/i.test(c.COLUMN_NAME)));
    });
    let saved;
    await t.test('values, units in column names, version and separate scan/save dates persist without recalculation',async()=>{
      const response=await request('patron','POST',body('completed-scan-001'));
      assert.equal(response.status,200);saved=response.value.data;
      for(const k of ['pulseRate','respiratoryRate','heartRateVariability','relaxationIndicator','quality','qualityScore','algorithmVersion','scanCompletedAt'])assert.equal(saved[k],body('completed-scan-001')[k]);
      assert.equal(saved.userId,2);assert.equal(saved.recordedAt,now.toISOString());
      assert.deepEqual((await createFacialScanService({pool}).history(user)).items,[saved]);
    });
    await t.test('unavailable values stay NULL and Fair estimates remain valid',async()=>{
      const scan=await service.save(user,body('unavailable-scan-1',{respiratoryRate:null,heartRateVariability:null,relaxationIndicator:null,quality:'Fair',qualityScore:60}));
      assert.equal(scan.respiratoryRate,null);assert.equal(scan.heartRateVariability,null);assert.equal(scan.relaxationIndicator,null);
      const [[r]]=await connection.query('SELECT BreathingRatePerMinute,HrvMilliseconds,RelaxationIndicator FROM FacialScanResult WHERE ID=?',[scan.id]);
      assert.deepEqual(Object.values(r),[null,null,null]);
    });
    await t.test('admins and caretakers cannot read a Patron result; each can save only personal scans',async()=>{
      for(const token of ['admin','caretaker']){
        assert.deepEqual((await request(token)).value.data.items,[]);
        const scan=await request(token,'POST',body('same-request-id-001'));
        assert.equal(scan.status,200);assert.equal(scan.value.data.userId,token==='admin'?1:3);
        assert.ok((await request(token)).value.data.items.every(r=>r.userId===scan.value.data.userId));
      }
      assert.equal((await request('patron')).value.data.items.length,2);
    });
    await t.test('concurrent retries create exactly one result and preserve its original recorded date',async()=>{
      const input=body('retry-scan-000001');
      const results=await Promise.all(Array.from({length:4},()=>service.save(user,input)));
      assert.equal(new Set(results.map(r=>r.id)).size,1);
      now=new Date('2026-12-14T09:00:00Z');
      assert.deepEqual(await service.save(user,input),results[0]);
      await assert.rejects(service.save(user,{...input,pulseRate:80}),e=>e.status===409);
    });
    await t.test('Poor quality, fabricated values, mismatched metadata and invalid/future dates are rejected',async()=>{
      for(const extra of [{quality:'Poor',qualityScore:40},{quality:'Good',qualityScore:60},{pulseRate:0},{respiratoryRate:0},
        {heartRateVariability:NaN},{pulseRate:'72'},{algorithmVersion:'unrecognised'},
        {scanCompletedAt:'2026-02-30T00:00:00.000Z'},{scanCompletedAt:'2027-01-01T00:00:00.000Z'},
        {relaxationIndicator:'Elevated pattern'}])await assert.rejects(service.save(user,body('invalid-scan-00001',extra)),e=>e.status===400);
      await assert.rejects(connection.query("INSERT INTO FacialScanResult(UserID,ClientID,PulseRateBpm,SignalQuality,QualityScorePercent,AlgorithmVersion,ScanCompletedAtUTC,RecordedAtUTC) VALUES(2,'invalid-db-scan-01',0,'Good',90,'v1',UTC_TIMESTAMP(),UTC_TIMESTAMP())"));
    });
    await t.test('history pagination is stable for identical save times and includes only this account',async()=>{
      for(let i=0;i<24;i++)await service.save(user,body(`pagination-scan-${String(i).padStart(4,'0')}`));
      const first=await service.history(user),second=await service.history(user,{cursor:first.nextCursor});
      assert.equal(first.items.length,20);assert.ok(first.nextCursor);
      const items=[...first.items,...second.items];assert.equal(items.length,27);assert.equal(new Set(items.map(r=>r.id)).size,27);
      assert.ok(items.every(r=>r.userId===2));assert.equal(second.nextCursor,null);
    });
    await t.test('privacy erasure scope covers only the new personal scan table',()=>{
      assert.deepEqual(require('../src/privacy/fulfilment').scopes.ERASE_PERSONAL_FACIAL_SCANS.steps,[['FacialScanResult','UserID=?']]);
    });
    await t.test('expired scans are hidden before cleanup and cannot be recreated by late save/retry',async()=>{
      now=new Date('2026-12-21T18:29:59.999Z'); // IST 21 Dec; oldest is 15 Dec.
      const oldest='2026-12-14T18:30:00.000Z',expired='2026-12-14T18:29:59.999Z';
      const boundary=await service.save(user,body('retention-boundary-01',{scanCompletedAt:oldest}));
      const visible=await service.history(user);assert.equal(visible.retentionDays,7);assert.equal(visible.oldestScanDate,'2026-12-15');
      assert.deepEqual(visible.items.map(r=>r.id),[boundary.id]);
      await assert.rejects(service.save(user,body('retention-too-old-01',{scanCompletedAt:expired})),e=>e.status===400);
      await assert.rejects(service.save(user,body('completed-scan-001')),e=>e.status===400);
      const [[oldRows]]=await connection.query('SELECT COUNT(*) n FROM FacialScanResult WHERE ScanCompletedAtUTC<?',[oldest.replace('T',' ').replace('Z','')]);
      assert.ok(Number(oldRows.n)>0); // Hidden immediately, even before the scheduled worker.
      const cleaned=await service.cleanup();assert.equal(cleaned.removed,Number(oldRows.n));
      assert.deepEqual((await service.history(user)).items.map(r=>r.id),[boundary.id]);
      await assert.rejects(service.save(user,body('completed-scan-001')),e=>e.status===400);
      now=new Date('2026-12-21T18:30:00.000Z');
      assert.deepEqual((await service.history(user)).items,[]);
      assert.equal((await service.cleanup()).removed,1);
      const [[remaining]]=await connection.query('SELECT COUNT(*) n FROM FacialScanResult');assert.equal(Number(remaining.n),0);
    });
    await t.test('cleanup preserves current scans, owners, other health tables and expired-page cursors',async()=>{
      await connection.query('CREATE TABLE MedicineSchedule(ID INT PRIMARY KEY,Note VARCHAR(20)); INSERT INTO MedicineSchedule VALUES(1,"unchanged"); CREATE TABLE BMIMeasurement(ID INT PRIMARY KEY,UserID BIGINT); INSERT INTO BMIMeasurement VALUES(1,2);');
      const current=await service.save(user,body('retention-current-01',{scanCompletedAt:now.toISOString()}));
      await service.save({UserID:1},body('retention-admin-0001',{scanCompletedAt:now.toISOString()}));
      const history=await service.history(user);assert.deepEqual(history.items.map(r=>r.id),[current.id]);
      assert.equal((await service.cleanup()).removed,0);
      for(const table of ['MedicineSchedule','BMIMeasurement']){const [[r]]=await connection.query('SELECT COUNT(*) n FROM '+table);assert.equal(Number(r.n),1);}
      const [[owner]]=await connection.query('SELECT COUNT(*) n FROM UserMaster');assert.equal(Number(owner.n),4);
      assert.equal((await service.history({UserID:1})).items.length,1);
      const cursor=Buffer.from(JSON.stringify(['2026-12-14T09:00:00.000Z','1'])).toString('base64url');
      assert.deepEqual((await service.history(user,{cursor})).items,[]);
      const [index]=await connection.query("SHOW INDEX FROM FacialScanResult WHERE Key_name='ix_facial_scan_expiry'");
      assert.deepEqual(index.map(row=>row.Column_name),['ScanCompletedAtUTC','ID']);
    });
  }finally{if(pool)await pool.end();await connection.query(`DROP DATABASE ${database}`);await connection.end();}
});
