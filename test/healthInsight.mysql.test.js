const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const mysql=require('mysql2/promise');
const apiRoot=process.env.HEALTH_INSIGHT_API_ROOT||path.join(__dirname,'..');
const {createHealthInsightService,windowFor,medicineDoctorDetail}=require(path.join(apiRoot,'src/services/healthInsight.service'));
const {createHealthInsightRouter}=require(path.join(apiRoot,'src/routes/healthInsight.routes'));
const socketPath=process.env.HEALTH_INSIGHT_TEST_SOCKET;

test('report period follows seven IST dates, including the midnight boundary',()=>{
  assert.equal(windowFor(new Date('2026-12-13T18:29:59.999Z')).from,'2026-12-07');
  const next=windowFor(new Date('2026-12-13T18:30:00Z'));
  assert.equal(next.to,'2026-12-14');assert.equal(next.from,'2026-12-08');assert.equal(next.startSql,'2026-12-07 18:30:00.000');
});
test('medicine doctor labels do not invent prescribers for OTC, unknown or legacy-default links',()=>{
  assert.deepEqual(medicineDoctorDetail({MedicineDoctorName:'dr. Dr. Example',MedicineSpecialityName:'Cardiology',DoctorSelectionSource:'selected_appointment'}),{label:'Dr. Example - Cardiology',legacy:false});
  assert.deepEqual(medicineDoctorDetail({MedicineDoctorName:'Must not appear',DoctorSelectionSource:'otc'}),{label:'OTC Medicines (Over-The-Counter)',legacy:false});
  assert.deepEqual(medicineDoctorDetail({MedicineSpecialityName:'General Medicine',DoctorSelectionSource:'legacy_default'}),{label:'Doctor not recorded - General Medicine (legacy default)',legacy:true});
  assert.match(medicineDoctorDetail({MedicineDoctorName:'Example',MedicineSpecialityName:'Cardiology',DoctorSelectionSource:'legacy_appointment'}).label,/legacy link/);
});

test('seven-day summary with synthetic MySQL data, role access and export checks',{skip:!socketPath},async t=>{
  const database=`health_insight_test_${process.pid}`,setup=await mysql.createConnection({socketPath,user:'root',multipleStatements:true});let pool;
  try{
    await setup.query(`CREATE DATABASE ${database}`);await setup.changeUser({database});
    await setup.query(`CREATE TABLE UserMaster(UserID BIGINT PRIMARY KEY,FirstName VARCHAR(100),LastName VARCHAR(100),MemberGroupID BIGINT,StatusID INT,DOB DATE,CreatedOn DATETIME DEFAULT CURRENT_TIMESTAMP);
      CREATE TABLE RoleMaster(RoleID INT PRIMARY KEY,RoleCode VARCHAR(20)); CREATE TABLE UserRoleMapping(UserID BIGINT,RoleID INT,IsActive INT);
      CREATE TABLE UserTokens(UserID BIGINT,AccessToken VARCHAR(30),IsActive BOOL);
      CREATE TABLE PlanMaster(PlanID INT PRIMARY KEY,PlanCode VARCHAR(30),MonthlyPrice DECIMAL(10,2));
      CREATE TABLE MemberGroupMaster(MemberGroupID BIGINT PRIMARY KEY,PlanID INT,PlanEndDate DATETIME);
      CREATE TABLE PatronPlanSelection(MemberGroupID BIGINT PRIMARY KEY,PatronIDs JSON,UpdatedAt DATETIME);
      CREATE TABLE CareAssignment(ID BIGINT PRIMARY KEY,PatronID BIGINT,CaretakerID BIGINT,State VARCHAR(20),FromDate DATE,ToDate DATE);
      INSERT INTO PlanMaster VALUES(1,'PREMIUM',799); INSERT INTO MemberGroupMaster VALUES(10,1,'2030-01-01'),(20,1,'2030-01-01');
      INSERT INTO RoleMaster VALUES(1,'PTA'),(2,'PT'),(3,'CT');
      INSERT INTO UserMaster(UserID,FirstName,LastName,MemberGroupID,StatusID,DOB) VALUES(1,'Sample','Admin',10,1,'1970-01-01'),(2,'Fictional','Patron',10,1,'1980-01-01'),(3,'Sample','Caretaker',20,1,'1990-01-01'),(4,'Other','Admin',20,1,'1970-01-01'),(5,'Other','Patron',20,1,'1980-01-01'),(6,'Same group','Admin',10,1,'1970-01-01'),(7,'Inactive','Patron',10,0,'1980-01-01');
      INSERT INTO UserRoleMapping VALUES(1,1,1),(2,2,1),(3,3,1),(4,1,1),(5,2,1),(6,1,1),(7,2,1);
      INSERT INTO UserTokens VALUES(1,'admin',1),(2,'patron',1),(3,'caretaker',1),(4,'other-admin',1),(7,'inactive',1),(2,'expired',0);
      INSERT INTO CareAssignment VALUES(1,2,3,'active','2026-12-01',NULL),(2,5,3,'ended','2026-12-01',NULL);
      CREATE TABLE IntakeTypeMaster(IntakeTypeId INT PRIMARY KEY,IntakeTypeName VARCHAR(40));INSERT INTO IntakeTypeMaster VALUES(1,'After food');
      CREATE TABLE MedicineMaster(MedicineId BIGINT PRIMARY KEY,PatronId BIGINT,MedicineName VARCHAR(255),IsDeleted INT);
      CREATE TABLE MedicineSchedule(ScheduleId BIGINT PRIMARY KEY,MedicineId BIGINT,PatronId BIGINT,ScheduleDate DATE,IntakeTime TIME,Dosage INT,IsDeleted INT,IntakeTypeId INT,CreatedDate DATETIME);
      CREATE TABLE MedicineIntakeLog(IntakeLogId BIGINT PRIMARY KEY,ScheduleId BIGINT,Status INT,UpdatedDate DATETIME);
      INSERT INTO MedicineMaster VALUES(10,2,'Example medicine A',0),(11,5,'Other account medicine',0);
      INSERT INTO MedicineSchedule VALUES(1,10,2,'2026-12-13','08:00',1,0,1,'2026-12-01'),(2,10,2,'2026-12-12','08:00',1,0,1,'2026-12-01'),(3,10,2,'2026-12-11','08:00',1,0,1,'2026-12-01'),(4,10,2,'2026-12-13','20:00',1,0,1,'2026-12-01'),(5,10,2,'2026-12-10','08:00',1,1,1,'2026-12-01'),(6,10,2,'2026-12-06','08:00',1,0,1,'2026-12-01'),(7,11,5,'2026-12-12','08:00',1,0,1,'2026-12-01');
      INSERT INTO MedicineIntakeLog VALUES(1,1,1,'2026-12-13 03:00:00'),(2,1,0,'2026-12-13 03:00:00'),(3,1,1,'2026-12-14 03:00:00'),(4,2,1,'2026-12-12 03:00:00'),(5,4,1,'2026-12-13 03:00:00');
      CREATE TABLE AppointmentStatusMaster(StatusId INT PRIMARY KEY,StatusName VARCHAR(40));INSERT INTO AppointmentStatusMaster VALUES(1,'Scheduled'),(2,'Deleted');
      CREATE TABLE DoctorAppointment(DoctorAppointmentId BIGINT PRIMARY KEY,PatronId BIGINT,AppointmentDate DATE,AppointmentTime TIME,DoctorName VARCHAR(150),Specialist VARCHAR(100),AppointmentDescription VARCHAR(500),Feedback VARCHAR(500),StatusId INT);
      INSERT INTO DoctorAppointment VALUES(1,2,'2026-12-12','10:00','Dr Example','General','User-entered issue',NULL,1),(2,2,'2026-11-27','10:00','Dr Older','General','Earlier issue','User-entered older feedback',1),(3,2,'2026-12-13','10:00','Deleted doctor','General','Deleted','Never display this',2);
      CREATE TABLE Vitals(VitalId BIGINT PRIMARY KEY,PatronId BIGINT,RecordedAt DATETIME,Temperature DOUBLE,SystolicBP INT,DiastolicBP INT,Pulse INT,BloodSugar DOUBLE,OxygenSaturation DOUBLE,HeartRate INT,RespiratoryRate INT);
      INSERT INTO Vitals VALUES(1,2,'2026-12-06 18:30:00',36.8,120,80,72,100,98,72,16),(2,2,'2026-12-06 18:29:59',36.8,999,999,72,100,98,72,16),(3,5,'2026-12-12 09:00:00',36.8,888,888,72,100,98,72,16);`);
    for(const name of ['20261213_personal_bmi.sql','20261213_personal_facial_scans.sql','20261125_walking_daily.sql','20261123_wellness.sql'])await setup.query(fs.readFileSync(path.join(__dirname,'../migrations',name),'utf8'));
    await setup.query(`INSERT INTO BMIMeasurement(UserID,ClientID,HeightCm,WeightKg,BMI,RecordedAtUTC) VALUES(2,'example-bmi-record-001',170,70,24.221453,'2026-12-01 09:00:00'),(5,'example-bmi-record-002',170,99,34.256,'2026-12-12 09:00:00');
      INSERT INTO FacialScanResult(UserID,ClientID,PulseRateBpm,BreathingRatePerMinute,HrvMilliseconds,RelaxationIndicator,SignalQuality,QualityScorePercent,AlgorithmVersion,ScanCompletedAtUTC,RecordedAtUTC) VALUES(2,'example-face-record-01',72,NULL,NULL,NULL,'Good',90,'restored-1.9.13-be72f6d-v1','2026-12-12 09:00:00','2026-12-12 09:00:01'),(2,'example-face-record-02',180,NULL,NULL,NULL,'Good',90,'restored-1.9.13-be72f6d-v1','2026-12-06 18:29:59','2026-12-12 09:00:01');
      INSERT INTO WalkingDailySnapshot VALUES(2,'2026-12-07',0,0,'step-estimate','2026-12-07 09:00:00'),(2,'2026-12-08',1200,780,'step-estimate','2026-12-08 09:00:00'),(5,'2026-12-08',9999,6500,'step-estimate','2026-12-08 09:00:00');
      INSERT INTO WellnessCheckIn(PatronID,CheckInDate,Feeling,SleepMinutes,SleepQuality,Mood,PainLevel,PainLocation,Notes,EnteredByID,UpdatedByID,CreatedAt,UpdatedAt) VALUES(2,'2026-12-07','okay',0,'poor','calm',0,'','Example note',2,2,'2026-12-07 09:00:00','2026-12-07 09:00:00'),(2,'2026-12-12','unwell',NULL,'not-recorded','low',2,'Knee','User-entered discomfort',1,1,'2026-12-12 09:00:00','2026-12-12 09:00:00');`);
    pool=mysql.createPool({socketPath,user:'root',database,connectionLimit:5});let now=new Date('2026-12-13T09:00:00Z');
    const service=createHealthInsightService({pool,clock:()=>now});
    const admin={UserID:1,RoleCode:'PTA'},patron={UserID:2,RoleCode:'PT'},ct={UserID:3,RoleCode:'CT'};
    const rejected=(p,status)=>assert.rejects(p,e=>e.status===status);
    const section=(r,key)=>r.sections.find(s=>s.key===key);
    let full,care;
    await t.test('dropdown scopes Self/linked PTs and current CT assignments; peers and unrelated people are excluded',async()=>{
      assert.deepEqual((await service.people(admin)).items.map(p=>p.id),[1,2]);assert.deepEqual((await service.people(patron)).items.map(p=>p.id),[2]);assert.deepEqual((await service.people(ct)).items.map(p=>p.id),[2]);
      for(const [u,id]of [[admin,5],[admin,6],[patron,1],[ct,5],[ct,1]])await rejected(service.summary(u,id),403);
      await rejected(service.people({UserID:3,RoleCode:'PTA'}),403);
      await rejected(service.summary(admin,'2 OR 1=1'),400);
      const self=await service.summary(admin,1);assert.equal(self.subject.id,1);assert.equal(self.accessClass,'full');assert.equal(section(self,'bmi').state,'empty');
    });
    await t.test('Patron and linked Admin get all seven subject sections; older BMI/feedback are dated separately',async()=>{
      full=await service.summary(admin,2);const own=await service.summary(patron,2);
      assert.deepEqual(full.sections,own.sections);assert.equal(full.accessClass,'full');assert.equal(full.subject.name,'Fictional Patron');
      assert.equal(section(full,'bmi').rows.length,1);assert.match(section(full,'bmi').summary.join(' '),/outside/);
      assert.equal(section(full,'appointments').rows.length,2);assert.match(section(full,'appointments').rows[1][0],/Outside report period/);
      assert.doesNotMatch(JSON.stringify(full),/Other account medicine|9999|888\/888|Never display this/);
    });
    await t.test('due counts distinguish explicit zero, absent logs, corrections, future and cancellations without double counting',()=>{
      const m=section(full,'medicines');assert.deepEqual(m.totals,{due:3,taken:1,notTaken:1,unrecorded:1,future:1,cancelled:1});assert.equal(m.rows.length,5);
      assert.equal(m.rows.find(r=>r[1].includes('13 Dec')&&r[1].includes('08:00'))[3],'Not taken');
      assert.equal(m.rows.find(r=>r[1].includes('11 Dec'))[3],'Unrecorded');assert.match(m.summary.join(' '),/not verified consumption time/);
    });
    await t.test('IST cutoff is inclusive, expired face data is excluded, missing steps/sleep are not zero-filled',()=>{
      assert.equal(section(full,'vitals').rows.length,1);assert.doesNotMatch(JSON.stringify(section(full,'vitals')),/999\/999/);
      assert.equal(section(full,'facial').rows.length,1);assert.match(section(full,'facial').rows[0][1],/Unavailable/);
      assert.equal(section(full,'walking').rows.length,2);assert.match(section(full,'walking').summary[0],/2 of 7/);assert.match(section(full,'walking').summary[1],/600/);
      assert.match(section(full,'wellness').summary[1],/across 1 recorded date/);assert.match(section(full,'wellness').summary[1],/0h 0m/);
    });
    await t.test('Caretaker never queries private-source tables; permitted sections match the selected Patron',async()=>{
      const queries=[];const wrap={query:(...args)=>{queries.push(args[0].sql||args[0]);return pool.query(...args);},getConnection:async()=>{
        const db=await pool.getConnection();return {query:(...args)=>{queries.push(args[0].sql||args[0]);return db.query(...args);},commit:()=>db.commit(),rollback:()=>db.rollback(),release:()=>db.release()};
      }};
      care=await createHealthInsightService({pool:wrap,clock:()=>now}).summary(ct,2);assert.equal(care.accessClass,'care');
      assert.ok(!queries.some(sql=>/FROM (BMIMeasurement|FacialScanResult|WalkingDailySnapshot)/.test(sql)));
      for(const key of ['bmi','facial','walking']){assert.equal(section(care,key).state,'restricted');assert.deepEqual(section(care,key).rows,[]);}
      for(const key of ['medicines','vitals','appointments','wellness'])assert.deepEqual(section(care,key),section(full,key));
    });
    await t.test('live access recheck rejects a snapshot if the assignment ends during its database read',async()=>{
      let revoked=false;const wrap={query:(...args)=>pool.query(...args),getConnection:async()=>{
        const db=await pool.getConnection();return {query:async(...args)=>{
          const result=await db.query(...args);if(!revoked&&/FROM Vitals/.test(args[0].sql||'')){revoked=true;await pool.query("UPDATE CareAssignment SET State='ended' WHERE ID=1");}return result;
        },commit:()=>db.commit(),rollback:()=>db.rollback(),release:()=>db.release()};
      }};
      await rejected(createHealthInsightService({pool:wrap,clock:()=>now}).summary(ct,2),403);
      await pool.query("UPDATE CareAssignment SET State='active' WHERE ID=1");
    });
    await t.test('export checks current subject access, mask, report age and current IST date without health writes',async()=>{
      assert.equal((await service.exportAccess(admin,2,{generatedAt:full.generatedAt,accessClass:'full'})).subjectId,2);
      await rejected(service.exportAccess(ct,2,{generatedAt:full.generatedAt,accessClass:'full'}),409);
      await rejected(service.exportAccess(admin,5,{generatedAt:full.generatedAt,accessClass:'full'}),403);
      await rejected(service.exportAccess(admin,2,{generatedAt:full.generatedAt,accessClass:'full',userId:4}),400);
      now=new Date('2026-12-13T09:06:00Z');await rejected(service.exportAccess(admin,2,{generatedAt:full.generatedAt,accessClass:'full'}),409);
      now=new Date('2026-12-13T18:30:01Z');await rejected(service.exportAccess(admin,2,{generatedAt:'2026-12-13T18:29:59.000Z',accessClass:'full'}),409);
      now=new Date('2026-12-13T09:00:00Z');
      await pool.query("UPDATE CareAssignment SET State='ended' WHERE ID=1");await rejected(service.exportAccess(ct,2,{generatedAt:care.generatedAt,accessClass:'care'}),403);
      await pool.query("UPDATE CareAssignment SET State='active' WHERE ID=1");
    });
    await t.test('HTTP authentication, strict query/body fields, no-store and no existing feature writes',async()=>{
      // Load the exact candidate middleware with only its DB dependency replaced
      // in memory. The older live module has no injectable factory; no production
      // config/connection or credential source is used for these test requests.
      const dbPath=require.resolve(path.join(apiRoot,'src/config/db')),authPath=require.resolve(path.join(apiRoot,'src/middlewares/session.middleware'));
      const previousDb=require.cache[dbPath],previousAuth=require.cache[authPath];
      const dbModule=new (require('node:module'))(dbPath);dbModule.exports=pool;dbModule.loaded=true;require.cache[dbPath]=dbModule;delete require.cache[authPath];
      const loaded=require(authPath),authenticate=loaded.createAuthenticateSession?loaded.createAuthenticateSession(pool,{retentionEnabled:()=>false}):loaded;
      if(previousDb)require.cache[dbPath]=previousDb;else delete require.cache[dbPath];
      if(previousAuth)require.cache[authPath]=previousAuth;else delete require.cache[authPath];
      const router=createHealthInsightRouter({service,authenticate});
      const request=(token,url='/people',method='GET',body)=>new Promise((resolve,reject)=>{
        const headers={};const req={url,method,body,query:Object.fromEntries(new URL(url,'http://local.test').searchParams),headers:token?{authorization:'Bearer '+token}:{}};
        const res={statusCode:200,set(k,v){headers[k]=v;return this;},status(s){this.statusCode=s;return this;},json(value){resolve({status:this.statusCode,value,headers});}};
        router.handle(req,res,error=>error?reject(error):resolve({status:404}));
      });
      for(const token of [null,'wrong','inactive','expired'])assert.equal((await request(token)).status,401);
      assert.equal((await request('patron','/people/1/summary')).status,403);assert.equal((await request('admin','/people?userId=4')).status,400);
      const view=await request('caretaker','/people/2/summary');assert.equal(view.status,200);assert.equal(view.headers['Cache-Control'],'no-store');
      const tables=['MedicineSchedule','MedicineIntakeLog','BMIMeasurement','FacialScanResult','Vitals','DoctorAppointment','WalkingDailySnapshot','WellnessCheckIn'];
      const snapshot=async()=>Promise.all(tables.map(async table=>(await pool.query('SELECT * FROM '+table))[0]));
      const before=await snapshot();await service.summary(admin,2);await service.summary(ct,2);await service.exportAccess(admin,2,{generatedAt:full.generatedAt,accessClass:'full'});assert.deepEqual(await snapshot(),before);
    });
    if(fs.existsSync(path.join(apiRoot,'src/services/recordMetadata.service.js')))await t.test('task 5 summary keeps author/time attribution and uses measured dates with labelled legacy fallback',async()=>{
      await setup.query("ALTER TABLE Vitals MODIFY VitalId BIGINT NOT NULL AUTO_INCREMENT, ADD COLUMN CreatedBy BIGINT NULL; INSERT INTO AppointmentStatusMaster VALUES(3,'Completed')");
      await setup.query(fs.readFileSync(path.join(__dirname,'../migrations/20261213_record_metadata.sql'),'utf8'));
      await setup.query('ALTER TABLE DoctorAppointment ADD HospitalName VARCHAR(200),ADD Address VARCHAR(300),ADD PhoneNumber VARCHAR(20)');
      await setup.query(fs.readFileSync(path.join(__dirname,'../migrations/20261213_doctor_feedback_history.sql'),'utf8'));
      const {createRecordMetadataService}=require(path.join(apiRoot,'src/services/recordMetadata.service'));
      const metadata=createRecordMetadataService({pool,clock:()=>now});
      await metadata.feedback(1,'Fictional entered feedback',1);await metadata.feedback(2,'Fictional updated older feedback',1);
      await setup.query("INSERT INTO DoctorAppointment(DoctorAppointmentId,PatronId,AppointmentDate,AppointmentTime,DoctorName,Specialist,AppointmentDescription,Feedback,StatusId) VALUES(4,2,'2026-12-11','10:00','Dr Legacy Example','General','Fictional earlier issue','Legacy feedback',3)");
      await metadata.feedback(4,'Fictional correction to legacy feedback',1);
      await metadata.insertVitals({patronId:2,createdBy:1,pulse:77,measuredAt:'2026-12-06T18:30:00.000Z'});
      await metadata.insertVitals({patronId:2,createdBy:1,pulse:78,measuredAt:'2026-12-06T18:29:59.000Z'});
      await metadata.insertVitals({patronId:2,createdBy:1,pulse:79});
      const current=await service.summary(admin,2),restricted=await service.summary(ct,2);
      const v=section(current,'vitals');assert.equal(v.rows.length,3);assert.match(JSON.stringify(v),/measurement time unknown/);assert.doesNotMatch(JSON.stringify(v),/Pulse: 78 BPM/);
      const a=section(current,'appointments');assert.match(JSON.stringify(a),/Entered by: Sample Admin/);assert.match(JSON.stringify(a),/13 Dec 2026/);
      assert.match(JSON.stringify(a),/Entered by: Not recorded/);assert.match(JSON.stringify(a),/Entry date unknown/);assert.match(JSON.stringify(a),/Fictional correction to legacy feedback/);
      assert.deepEqual(section(current,'vitals'),section(restricted,'vitals'));
      if(process.env.RECORD_METADATA_EVIDENCE_DIR){fs.mkdirSync(process.env.RECORD_METADATA_EVIDENCE_DIR,{recursive:true});for(const [mode,report]of [['full',current],['caretaker',restricted]])fs.writeFileSync(path.join(process.env.RECORD_METADATA_EVIDENCE_DIR,`fictional-${mode}-report.json`),JSON.stringify(report,null,2));}
    });
    await t.test('latest three feedback entries consolidate matching doctors across visits without mixing people or namesakes',async()=>{
      const {createRecordMetadataService}=require(path.join(apiRoot,'src/services/recordMetadata.service'));
      const metadata=createRecordMetadataService({pool,clock:()=>now});
      const add=async(id,patron,doctor,clinic,phone,status=3)=>setup.query(`INSERT INTO DoctorAppointment
        (DoctorAppointmentId,PatronId,AppointmentDate,AppointmentTime,DoctorName,Specialist,HospitalName,Address,PhoneNumber,AppointmentDescription,StatusId)
        VALUES(?,?,'2026-11-01','10:00',?,'General',?,'Sample clinic address',?,'Fictional earlier issue',?)`,[id,patron,doctor,clinic,phone,status]);
      await add(10,2,'Dr History Example','Sample clinic','9000011111');
      await add(11,2,'  dr history example  ',' SAMPLE   clinic ','90000-11111');
      await add(12,5,'Dr History Example','Sample clinic','9000011111');
      await add(13,2,'Dr History Example','Different clinic','9000022222');
      await add(14,2,'Deleted History Example','Sample clinic','9000033333',2);
      for(const id of [15,16])await setup.query(`INSERT INTO DoctorAppointment
        (DoctorAppointmentId,PatronId,AppointmentDate,AppointmentTime,DoctorName,Specialist,AppointmentDescription,Feedback,StatusId)
        VALUES(?,2,'2026-11-01','10:00','Ambiguous name','General','Legacy issue',?,3)`,[id,`Undated legacy note ${id}`]);
      now=new Date('2026-12-01T04:30:00Z');await metadata.feedback(10,'History first outside the period',1);
      now=new Date('2026-12-02T04:30:00Z');await metadata.feedback(10,'History second outside the period',2);
      now=new Date('2026-12-03T04:30:00Z');await metadata.feedback(11,'History third across visits',1);
      // Same entry timestamp: the stable feedback ID puts the later saved entry first.
      await metadata.feedback(10,'History fourth latest across visits',2);
      await metadata.feedback(12,'Other person feedback must not appear',4);
      await metadata.feedback(13,'Same name different doctor must stay separate',1);
      await setup.query("INSERT INTO DoctorAppointmentFeedback(DoctorAppointmentId,Feedback,EnteredBy,EnteredAtUTC) VALUES(14,'Deleted history must not appear',1,'2026-12-03 04:30:00')");
      now=new Date('2026-12-13T09:00:00Z');
      const current=await service.summary(admin,2),restricted=await service.summary(ct,2),a=section(current,'appointments');
      const historyRows=a.rows.filter(r=>r[4].startsWith('Feedback entry')&&r[1].toLowerCase().includes('dr history example'));
      assert.equal(historyRows.length,4); // Three for one doctor, one for the namesake at a different clinic.
      assert.deepEqual(historyRows.slice(0,3).map(r=>r[3].split('\n')[0]),[
        'Same name different doctor must stay separate','History fourth latest across visits','History third across visits']);
      assert.ok(historyRows.some(r=>r[3].startsWith('History second outside the period')));
      assert.ok(historyRows.every(r=>r[3].includes('Feedback outside report period')&&r[0].includes('Appointment outside report period')));
      assert.doesNotMatch(JSON.stringify(a),/History first outside the period|Other person feedback must not appear|Deleted history must not appear/);
      const unknown=a.rows.filter(r=>r[1].startsWith('Ambiguous name'));assert.equal(unknown.length,2);assert.ok(unknown.every(r=>r[3].includes('Entered (IST): Not recorded')));
      assert.equal((await pool.query('SELECT COUNT(*) n FROM DoctorAppointment WHERE DoctorAppointmentId IN (10,11)'))[0][0].n,2);
      assert.equal((await pool.query('SELECT COUNT(*) n FROM DoctorAppointmentFeedback WHERE DoctorAppointmentId IN (10,11)'))[0][0].n,4);
      assert.deepEqual(section(restricted,'appointments'),a);
      if(process.env.FEEDBACK_HISTORY_EVIDENCE_DIR){fs.mkdirSync(process.env.FEEDBACK_HISTORY_EVIDENCE_DIR,{recursive:true});for(const [mode,report]of [['full',current],['caretaker',restricted]])fs.writeFileSync(path.join(process.env.FEEDBACK_HISTORY_EVIDENCE_DIR,`fictional-${mode}-report.json`),JSON.stringify(report,null,2));}
    });
    await t.test('medicine doctor joins preserve doses/statuses and protect against cross-person appointment links',async()=>{
      const before=section(await service.summary(admin,2),'medicines');
      assert.equal(before.medicineDoctors,undefined);
      await setup.query(`CREATE TABLE DoctorSpecialityMaster(SpecialityID INT PRIMARY KEY,SpecialityName VARCHAR(200),IsActive INT DEFAULT 1);
        INSERT INTO DoctorSpecialityMaster VALUES(1,'General Medicine',1),(2,'Cardiology',1);
        ALTER TABLE DoctorAppointment ADD SpecialityID INT NULL;
        ALTER TABLE MedicineMaster ADD DoctorAppointmentId BIGINT NULL,ADD SpecialityID INT NULL,ADD DoctorSelectionSource VARCHAR(30) NULL;
        ALTER TABLE MedicineSchedule ADD SpecialityID INT NULL;
        UPDATE DoctorAppointment SET DoctorName='Dr. Medicine Example',SpecialityID=1 WHERE DoctorAppointmentId=1;
        UPDATE MedicineMaster SET DoctorAppointmentId=1,SpecialityID=1,DoctorSelectionSource='selected_appointment' WHERE MedicineId=10;
        UPDATE MedicineSchedule SET SpecialityID=2 WHERE MedicineId=10;`);
      const medicine=()=>service.summary(admin,2).then(r=>section(r,'medicines'));
      let result=await medicine();assert.deepEqual(result.rows,before.rows);assert.deepEqual(result.totals,before.totals);
      assert.equal(result.medicineDoctors.length,result.rows.length);
      assert.ok(result.medicineDoctors.every(d=>d.label==='Dr. Medicine Example - Cardiology'&&!d.legacy));
      assert.deepEqual(section(await service.summary(ct,2),'medicines'),result);
      await setup.query("UPDATE MedicineMaster SET DoctorSelectionSource='legacy_appointment' WHERE MedicineId=10");
      assert.ok((await medicine()).medicineDoctors.every(d=>d.legacy&&d.label.includes('(legacy link)')));
      await setup.query("UPDATE MedicineMaster SET DoctorSelectionSource='otc' WHERE MedicineId=10");
      assert.ok((await medicine()).medicineDoctors.every(d=>d.label==='OTC Medicines (Over-The-Counter)'&&!d.legacy));
      await setup.query("UPDATE MedicineMaster SET DoctorSelectionSource='selected_appointment' WHERE MedicineId=10; UPDATE DoctorAppointment SET PatronId=5 WHERE DoctorAppointmentId=1");
      assert.ok((await medicine()).medicineDoctors.every(d=>d.label==='Doctor not recorded - Cardiology'));
      await setup.query("UPDATE MedicineMaster SET DoctorAppointmentId=NULL,DoctorSelectionSource='legacy_default' WHERE MedicineId=10; UPDATE MedicineSchedule SET SpecialityID=NULL WHERE MedicineId=10");
      assert.ok((await medicine()).medicineDoctors.every(d=>d.label==='Doctor not recorded - General Medicine (legacy default)'&&d.legacy));
    });
    if(process.env.HEALTH_INSIGHT_EVIDENCE_DIR){
      fs.mkdirSync(process.env.HEALTH_INSIGHT_EVIDENCE_DIR,{recursive:true});
      fs.writeFileSync(path.join(process.env.HEALTH_INSIGHT_EVIDENCE_DIR,'fictional-full-report.json'),JSON.stringify(full,null,2));
      fs.writeFileSync(path.join(process.env.HEALTH_INSIGHT_EVIDENCE_DIR,'fictional-caretaker-report.json'),JSON.stringify(care,null,2));
    }
  }finally{if(pool)await pool.end();await setup.query(`DROP DATABASE ${database}`);await setup.end();}
});
