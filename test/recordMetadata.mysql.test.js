const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),mysql=require('mysql2/promise');
const apiRoot=process.env.RECORD_METADATA_API_ROOT||path.join(__dirname,'..');
const {createRecordMetadataService,measuredTime}=require(path.join(apiRoot,'src/services/recordMetadata.service'));
test('measurement timestamps reject impossible, noncanonical and future instants; unknown stays null',()=>{
  const now=new Date('2026-12-13T09:00:00Z');assert.equal(measuredTime(null,now),null);
  assert.equal(measuredTime('2026-12-06T18:30:00.000Z',now),'2026-12-06 18:30:00.000');
  for(const value of ['2026-02-30T00:00:00.000Z','2026-12-14T00:00:00.000Z','2026-12-13','2026-12-13T09:00:00+05:30',true])assert.throws(()=>measuredTime(value,now));
});
test('record metadata migration and atomic writes on isolated synthetic MySQL',{skip:!process.env.RECORD_METADATA_TEST_SOCKET},async t=>{
  const database=`record_metadata_test_${process.pid}`,setup=await mysql.createConnection({socketPath:process.env.RECORD_METADATA_TEST_SOCKET,user:'root',multipleStatements:true});let pool;
  try{
    await setup.query(`CREATE DATABASE ${database}`);await setup.changeUser({database});
    await setup.query(`CREATE TABLE UserMaster(UserID BIGINT PRIMARY KEY,FirstName VARCHAR(100),LastName VARCHAR(100));INSERT INTO UserMaster VALUES(1,'Sample','Admin'),(2,'Fictional','Patron'),(3,'Sample','Caretaker');
      CREATE TABLE AppointmentStatusMaster(StatusId INT PRIMARY KEY,StatusName VARCHAR(40));INSERT INTO AppointmentStatusMaster VALUES(1,'Scheduled'),(2,'Completed'),(3,'Deleted');
      CREATE TABLE DoctorAppointment(DoctorAppointmentId BIGINT PRIMARY KEY,PatronId BIGINT,AppointmentDate DATE,AppointmentTime TIME,Feedback VARCHAR(500),StatusId INT);
      INSERT INTO DoctorAppointment VALUES(1,2,'2026-12-12','10:00',NULL,1),(2,2,'2026-12-10','10:00','Legacy feedback',2),(3,2,'2026-12-14','10:00',NULL,1),(4,2,'2026-12-12','10:00',NULL,3);
      CREATE TABLE Vitals(VitalId BIGINT PRIMARY KEY AUTO_INCREMENT,PatronId BIGINT,Temperature DECIMAL(5,2),SystolicBP INT,DiastolicBP INT,Pulse INT,BloodSugar DECIMAL(6,2),OxygenSaturation DECIMAL(5,2),HeartRate INT,RespiratoryRate INT,RecordedAt DATETIME,CreatedBy BIGINT);
      INSERT INTO Vitals(PatronId,Pulse,RecordedAt,CreatedBy) VALUES(2,72,'2026-12-01 09:00:00',1);`);
    pool=mysql.createPool({socketPath:process.env.RECORD_METADATA_TEST_SOCKET,user:'root',database,connectionLimit:5});let now=new Date('2026-12-13T09:00:00Z');const service=createRecordMetadataService({pool,clock:()=>now});
    assert.deepEqual(await service.capabilities(),{version:1,measuredAt:false,feedbackAttribution:false});
    const migration=fs.readFileSync(path.join(__dirname,'../migrations/20261213_record_metadata.sql'),'utf8');await setup.query(migration);await setup.query(migration);
    assert.deepEqual(await service.capabilities(),{version:1,measuredAt:true,feedbackAttribution:true});
    await assert.rejects(service.feedback(1,'Must not overwrite before history migration',1),e=>e.status===503);
    const historyMigration=fs.readFileSync(path.join(__dirname,'../migrations/20261213_doctor_feedback_history.sql'),'utf8');
    await setup.query(historyMigration);await setup.query(historyMigration);
    const one=async id=>(await pool.query({sql:'SELECT * FROM DoctorAppointment WHERE DoctorAppointmentId=?',dateStrings:true},[id]))[0][0];
    const history=async id=>(await pool.query({sql:'SELECT * FROM DoctorAppointmentFeedback WHERE DoctorAppointmentId=? ORDER BY FeedbackId',dateStrings:true},[id]))[0];
    await t.test('nullable migration preserves legacy feedback and vitals without inventing metadata',async()=>{
      const old=await one(2);assert.equal(old.FeedbackEnteredBy,null);assert.equal(old.FeedbackEnteredAtUTC,null);
      assert.equal((await pool.query('SELECT MeasuredAtUTC FROM Vitals WHERE VitalId=1'))[0][0].MeasuredAtUTC,null);
    });
    await t.test('new feedback appends authenticated author/time and completes the same appointment without overwriting it',async()=>{
      await service.feedback(1,'User-entered feedback',1);const row=await one(1);
      assert.equal(row.Feedback,null);assert.equal(row.FeedbackEnteredBy,null);assert.equal(row.StatusId,2);
      const [entry]=await history(1);assert.equal(entry.Feedback,'User-entered feedback');assert.equal(entry.EnteredBy,1);assert.equal(entry.EnteredAtUTC,'2026-12-13 09:00:00.000');
    });
    await t.test('changed submissions append; identical concurrent retries do not duplicate; legacy text stays intact',async()=>{
      const before=await history(1);
      now=new Date('2026-12-13T09:10:00Z');await Promise.all([service.feedback(1,'Corrected feedback',3),service.feedback(1,'Corrected feedback',3)]);
      const entries=await history(1);assert.equal(entries.length,2);assert.deepEqual(entries[0],before[0]);assert.equal(entries[1].EnteredBy,3);assert.equal(entries[1].EnteredAtUTC,'2026-12-13 09:10:00.000');
      now=new Date('2026-12-13T09:20:00Z');await service.feedback(1,'Corrected feedback',2);assert.deepEqual(await history(1),entries);
      const original=await one(2);await service.feedback(2,'Corrected legacy feedback',1);assert.deepEqual(await one(2),original);
      const legacy=await history(2);assert.equal(legacy.length,2);assert.equal(legacy[0].Feedback,'Legacy feedback');assert.equal(legacy[0].EnteredAtUTC,null);assert.equal(legacy[0].EnteredBy,null);assert.equal(legacy[0].IsLegacy,1);assert.equal(legacy[1].EnteredBy,1);
    });
    await t.test('future/deleted feedback, missing actor and invalid dates do not write records',async()=>{
      const before=await one(3);await assert.rejects(service.feedback(3,'Too early',1));assert.deepEqual(await one(3),before);
      await assert.rejects(service.feedback(4,'Deleted',1),e=>e.status===404);await assert.rejects(service.feedback(1,'No actor',undefined));
      await assert.rejects(service.insertVitals({patronId:2,createdBy:1,pulse:72,measuredAt:'2027-01-01T00:00:00.000Z'}));
      assert.equal((await pool.query('SELECT COUNT(*) n FROM Vitals'))[0][0].n,1);
    });
    await t.test('measurement time and server saving time stay distinct; legacy client can omit measurement',async()=>{
      const id=await service.insertVitals({patronId:2,createdBy:1,pulse:75,measuredAt:'2026-12-06T18:30:00.000Z'});
      const [row]=await service.vitalDetails([id],2);assert.equal(row.MeasuredAtUTC,'2026-12-06 18:30:00.000');assert.equal(row.RecordedAt,'2026-12-13 09:20:00');
      const unknown=await service.insertVitals({patronId:2,createdBy:3,pulse:73});assert.equal((await service.vitalDetails([unknown],2))[0].MeasuredAtUTC,null);
      assert.deepEqual(await service.vitalDetails([id],3),[]);assert.deepEqual(await service.feedbackDetails([1],3),[]);
      const latest=(await service.feedbackDetails([1],2))[0];assert.equal(latest.Feedback,'Corrected feedback');assert.equal(latest.FeedbackEnteredByName,'Sample Caretaker');assert.equal(latest.FeedbackUpdatedAtUTC,null);
    });
    await t.test('write failure rolls back text, status and metadata together',async()=>{
      const before=await one(1),beforeHistory=await history(1);const db=await pool.getConnection();await db.beginTransaction();
      await service.feedback(1,'A transaction later rolled back',2,db);await db.rollback();db.release();assert.deepEqual(await one(1),before);assert.deepEqual(await history(1),beforeHistory);
      await setup.query("CREATE TRIGGER reject_feedback BEFORE INSERT ON DoctorAppointmentFeedback FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Synthetic failure'");
      await assert.rejects(service.feedback(1,'Failed insert',2),e=>e.status===503);assert.deepEqual(await history(1),beforeHistory);assert.deepEqual(await one(1),before);
      await setup.query('DROP TRIGGER reject_feedback');
      await setup.query("INSERT INTO DoctorAppointment(DoctorAppointmentId,PatronId,AppointmentDate,AppointmentTime,Feedback,StatusId) VALUES(7,2,'2026-12-01','10:00','Original legacy note',1)");
      await setup.query("CREATE TRIGGER reject_feedback BEFORE INSERT ON DoctorAppointmentFeedback FOR EACH ROW BEGIN IF NEW.IsLegacy=0 THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Synthetic new entry failure'; END IF; END");
      await assert.rejects(service.feedback(7,'Failed new note after preserving legacy',1),e=>e.status===503);
      assert.deepEqual(await history(7),[]);assert.equal((await one(7)).Feedback,'Original legacy note');assert.equal((await one(7)).StatusId,1);
      await setup.query('DROP TRIGGER reject_feedback');
    });
    await t.test('legacy known latest-entry metadata is preserved and identical legacy submissions invent no new entry',async()=>{
      await setup.query("INSERT INTO DoctorAppointment(DoctorAppointmentId,PatronId,AppointmentDate,AppointmentTime,Feedback,StatusId,FeedbackEnteredBy,FeedbackEnteredAtUTC,FeedbackUpdatedBy,FeedbackUpdatedAtUTC) VALUES(6,2,'2026-12-01','10:00','Known legacy note',2,1,'2026-12-01 06:00:00',3,'2026-12-02 06:00:00')");
      await service.feedback(6,'Known legacy note',2);assert.deepEqual(await history(6),[]);
      const original=await one(6);await service.feedback(6,'Additional feedback',2);assert.deepEqual(await one(6),original);
      const entries=await history(6);assert.equal(entries[0].EnteredBy,3);assert.equal(entries[0].EnteredAtUTC,'2026-12-02 06:00:00.000');assert.equal(entries[1].EnteredBy,2);
    });
    await t.test('feedback eligibility uses the appointment IST instant rather than the server local clock',async()=>{
      await setup.query("INSERT INTO DoctorAppointment(DoctorAppointmentId,PatronId,AppointmentDate,AppointmentTime,StatusId) VALUES(5,2,'2026-12-13','14:30',1)");
      await assert.rejects(createRecordMetadataService({pool,clock:()=>new Date('2026-12-13T08:59:59Z')}).feedback(5,'Early',1),e=>e.status===400);
      await createRecordMetadataService({pool,clock:()=>new Date('2026-12-13T09:00:00Z')}).feedback(5,'After the appointment time',1);
      assert.equal((await history(5))[0].EnteredAtUTC,'2026-12-13 09:00:00.000');
    });
    await t.test('the real repositories preserve stored-procedure responses and add the new read metadata',async()=>{
      await setup.query('ALTER TABLE DoctorAppointment ADD DoctorName VARCHAR(150),ADD Specialist VARCHAR(150),ADD HospitalName VARCHAR(200),ADD Address VARCHAR(300),ADD PhoneNumber VARCHAR(20),ADD AppointmentDescription VARCHAR(500),ADD CreatedAt DATETIME DEFAULT CURRENT_TIMESTAMP');
      for(const name of ['sp_get_vitals.sql','USP_GetDoctorAppointments.sql']){
        const sql=fs.readFileSync(path.join(__dirname,'../../ELDARADB/PROCEDURES',name),'utf8').replace(/^DELIMITER .*$/gm,'').replaceAll('$$',';');await setup.query(sql);
      }
      const Module=require('node:module'),dbPath=require.resolve(path.join(apiRoot,'src/config/db')),old=require.cache[dbPath];
      const m=new Module(dbPath);m.exports=pool;m.loaded=true;require.cache[dbPath]=m;
      try{
        const doctors=require(path.join(apiRoot,'src/repositories/doctorAppointment.repository'));
        const rows=await doctors.getDoctorAppointments(2);const row=rows.find(r=>Number(r.DoctorAppointmentId)===1);
        assert.equal(row.Feedback,'Corrected feedback');assert.equal(row.FeedbackEnteredByName,'Sample Caretaker');assert.equal(row.FeedbackEnteredAtUTC,'2026-12-13T09:10:00.000Z');assert.equal(row.FeedbackUpdatedAtUTC,null);
        const vitals=require(path.join(apiRoot,'src/repositories/vitals.repository'));const values=await vitals.getVitals({patronId:2,pageNumber:1,pageSize:50});
        assert.equal(values.pagination.totalCount,3);assert.ok(values.data.some(r=>r.measuredAt==='2026-12-06T18:30:00.000Z'));assert.ok(values.data.every(r=>r.savedAt));
      }finally{if(old)require.cache[dbPath]=old;else delete require.cache[dbPath];}
    });
    await t.test('history follows parent appointment erasure without changing other subjects',async()=>{
      const before=await history(2);await setup.query('DELETE FROM DoctorAppointment WHERE DoctorAppointmentId=5');assert.deepEqual(await history(5),[]);assert.deepEqual(await history(2),before);
    });
  }finally{if(pool)await pool.end();await setup.query(`DROP DATABASE ${database}`);await setup.end();}
});
