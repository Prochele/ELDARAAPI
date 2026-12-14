const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const mysql=require('mysql2/promise');
const {createDoctorSpecialityService}=require('../src/services/doctorSpeciality.service');
const {recentFeedbackSQL}=require('../src/services/doctorFeedbackHistory');
const socket=process.env.DOCTOR_SPECIALITY_TEST_SOCKET;
test('specialty migration, ID saves, legacy compatibility and doctor grouping on isolated MySQL',{skip:!socket},async t=>{
 const db=await mysql.createConnection({socketPath:socket,user:'root',multipleStatements:true,dateStrings:true});
 const name='speciality_test_'+process.pid;let pool;
 try{
  await db.query(`CREATE DATABASE ${name} CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci`);await db.changeUser({database:name});
  await db.query(`CREATE TABLE AppointmentStatusMaster(StatusId INT PRIMARY KEY,StatusName VARCHAR(50));
    INSERT INTO AppointmentStatusMaster VALUES(1,'Scheduled'),(2,'Completed'),(3,'Deleted');
    CREATE TABLE UserMaster(UserID BIGINT PRIMARY KEY,FirstName VARCHAR(50),LastName VARCHAR(50));
    INSERT INTO UserMaster VALUES(1,'Synthetic','Admin');
    CREATE TABLE DoctorAppointment(DoctorAppointmentId BIGINT AUTO_INCREMENT PRIMARY KEY,PatronId BIGINT NOT NULL,
      AppointmentDate DATE NOT NULL,AppointmentTime TIME NOT NULL,DoctorName VARCHAR(150) NOT NULL,Specialist VARCHAR(150),
      HospitalName VARCHAR(200),Address VARCHAR(300),PhoneNumber VARCHAR(20),AppointmentDescription VARCHAR(500),Feedback VARCHAR(500),
      StatusId INT NOT NULL,CreatedBy BIGINT NOT NULL,CreatedAt DATETIME DEFAULT CURRENT_TIMESTAMP,
      FeedbackEnteredBy BIGINT,FeedbackEnteredAtUTC DATETIME(3),FeedbackUpdatedBy BIGINT,FeedbackUpdatedAtUTC DATETIME(3));`);
  const snapshot=fs.readFileSync(path.join(__dirname,'../../ELDARADB/CURRENT/railway-schema.sql'),'utf8');
  await db.query(snapshot.match(/CREATE PROCEDURE `USP_AddDoctorAppointment`\([\s\S]*?END\$\$/)[0].slice(0,-2));
  await db.query(fs.readFileSync(path.join(__dirname,'../../ELDARADB/MIGRATIONS/2026-12-14-doctor-speciality-master.sql'),'utf8'));
  const labels=['Cardio',...Array(4).fill('Cardiologist'),...Array(4).fill('Dentist'),'ENT','Eye','Gastroenterologist',...Array(3).fill('General'),...Array(2).fill('GP'),...Array(2).fill('Neurologist'),'Ortho','Sukllukku'];
  for(const label of labels)await db.query(`INSERT INTO DoctorAppointment(PatronId,AppointmentDate,AppointmentTime,DoctorName,Specialist,
    HospitalName,Address,PhoneNumber,AppointmentDescription,Feedback,StatusId,CreatedBy) VALUES(1,'2026-12-01','10:00','Synthetic Doctor',?,'Clinic A','Synthetic address','000','Synthetic issue','Original note',2,1)`,[label]);
  const [before]=await db.query('SELECT * FROM DoctorAppointment ORDER BY DoctorAppointmentId');
  const migration=fs.readFileSync(path.join(__dirname,'../migrations/20261214_appointment_speciality_id.sql'),'utf8');
  assert.equal(migration,fs.readFileSync(path.join(__dirname,'../../ELDARADB/MIGRATIONS/2026-12-14-appointment-speciality-id.sql'),'utf8'));
  await db.query(migration);await db.query(migration);
  pool=mysql.createPool({socketPath:socket,user:'root',database:name,connectionLimit:4,dateStrings:true});
  const service=createDoctorSpecialityService({pool});
  const [[dentistry]]=await db.query("SELECT SpecialityID FROM DoctorSpecialityMaster WHERE SpecialityName='Dentistry'");
  const dentistryID=dentistry.SpecialityID;
  const payload={PatronId:1,AppointmentDate:'2026-12-21',AppointmentTime:'10:00',DoctorName:'New Synthetic Doctor',HospitalName:'Clinic B',Address:'Address',PhoneNumber:'000',AppointmentDescription:'Synthetic',CreatedBy:1};
  const count=async()=>Number((await db.query('SELECT COUNT(*) n FROM DoctorAppointment'))[0][0].n);
  await t.test('all 21 reviewed labels gain valid IDs while every original value is preserved',async()=>{
    const [after]=await db.query('SELECT * FROM DoctorAppointment ORDER BY DoctorAppointmentId');
    assert.equal(after.length,21);assert(after.every(r=>Number.isInteger(r.SpecialityID)));
    const expected=[2,2,2,2,2,dentistryID,dentistryID,dentistryID,dentistryID,24,25,5,1,1,1,1,1,3,3,19,1];
    for(let i=0;i<after.length;i++){const {SpecialityID,...original}=after[i];assert.equal(SpecialityID,expected[i]);assert.deepEqual(original,before[i]);}
    const master=await service.listActive();assert.equal(master.length,27);assert.equal(master.find(r=>r.SpecialityName==='Dentistry').SpecialityID,dentistryID);
    assert.deepEqual(master.map(r=>r.SpecialityName),[...master.map(r=>r.SpecialityName)].sort((a,b)=>a.localeCompare(b,'en')));
    await assert.rejects(db.query('UPDATE DoctorAppointment SET SpecialityID=999 WHERE DoctorAppointmentId=1'),{code:'ER_NO_REFERENCED_ROW_2'});
    await assert.rejects(db.query('DELETE FROM DoctorSpecialityMaster WHERE SpecialityID=2'),{code:'ER_ROW_IS_REFERENCED_2'});
  });
  await t.test('new form IDs are validated and master labels cannot be forged',async()=>{
    const beforeCount=await count();
    for(const id of [null,0,-1,2.5,'2',999])await assert.rejects(service.createAppointment({...payload,SpecialityID:id}),e=>e.status===400);
    assert.equal(await count(),beforeCount);
    const saved=await service.createAppointment({...payload,SpecialityID:2,Specialist:'Forged label'});
    const [[row]]=await db.query('SELECT SpecialityID,Specialist FROM DoctorAppointment WHERE DoctorAppointmentId=?',[saved.DoctorAppointmentId]);assert.deepEqual(row,{SpecialityID:2,Specialist:'Cardiology'});
    await db.query('UPDATE DoctorSpecialityMaster SET IsActive=0 WHERE SpecialityID=?',[dentistryID]);
    assert(!(await service.listActive()).some(r=>r.SpecialityID===dentistryID));
    await assert.rejects(service.createAppointment({...payload,SpecialityID:dentistryID}),e=>e.status===400);
    const decorated=await service.decorateAppointments([{DoctorAppointmentId:6,Specialist:'Dentist'}]);assert.equal(decorated[0].Specialist,'Dentistry');
    await db.query('UPDATE DoctorSpecialityMaster SET IsActive=1 WHERE SpecialityID=?',[dentistryID]);
  });
  await t.test('legacy apps retain text compatibility and failed ID links roll back the entire appointment',async()=>{
    const known=await service.createAppointment({...payload,Specialist:'Cardiologist'});
    const unknown=await service.createAppointment({...payload,Specialist:'Unmapped legacy text'});
    const [[mapped]]=await db.query('SELECT SpecialityID,Specialist FROM DoctorAppointment WHERE DoctorAppointmentId=?',[known.DoctorAppointmentId]);assert.deepEqual(mapped,{SpecialityID:2,Specialist:'Cardiologist'});
    const [[unmapped]]=await db.query('SELECT SpecialityID,Specialist FROM DoctorAppointment WHERE DoctorAppointmentId=?',[unknown.DoctorAppointmentId]);assert.deepEqual(unmapped,{SpecialityID:null,Specialist:'Unmapped legacy text'});
    await db.query("CREATE TRIGGER reject_speciality_link BEFORE UPDATE ON DoctorAppointment FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Synthetic failure'");
    const n=await count();await assert.rejects(service.createAppointment({...payload,SpecialityID:2}),e=>e.status===503);assert.equal(await count(),n);await db.query('DROP TRIGGER reject_speciality_link');
  });
  await t.test('the unchanged admin text editor cannot leave a stale specialty ID after editing',async()=>{
    assert.deepEqual(await service.legacyLinkForUpdate(21,{Specialist:'Sukllukku'}),{});
    assert.deepEqual(await service.legacyLinkForUpdate(1,{DoctorName:'Renamed'}),{});
    assert.deepEqual(await service.legacyLinkForUpdate(1,{Specialist:'Neurologist'}),{SpecialityID:3});
    assert.deepEqual(await service.legacyLinkForUpdate(1,{Specialist:'Unmapped new label'}),{SpecialityID:null});
  });
  await t.test('feedback uses specialty IDs across old/new labels, keeps latest three, clinic and patron boundaries',async()=>{
    await db.query(fs.readFileSync(path.join(__dirname,'../migrations/20261213_doctor_feedback_history.sql'),'utf8'));
    await db.query("UPDATE DoctorAppointment SET Feedback=NULL,HospitalName='Other Clinic' WHERE DoctorAppointmentId>2");
    await db.query("UPDATE DoctorAppointment SET Feedback=NULL WHERE DoctorAppointmentId IN (1,2)");
    for(let i=1;i<=4;i++)await db.query('INSERT INTO DoctorAppointmentFeedback(DoctorAppointmentId,Feedback,EnteredBy,EnteredAtUTC) VALUES(?,?,1,?)',[i%2+1,'Synthetic feedback '+i,`2026-12-0${i+1} 10:00:00`]);
    await db.query("INSERT INTO DoctorAppointmentFeedback(DoctorAppointmentId,Feedback,EnteredBy,EnteredAtUTC) VALUES(3,'Other clinic feedback',1,'2026-12-07 10:00:00')");
    const other=await service.createAppointment({...payload,PatronId:99,SpecialityID:2,DoctorName:'Synthetic Doctor',HospitalName:'Clinic A',Address:'Synthetic address',PhoneNumber:'000'});
    await db.query("INSERT INTO DoctorAppointmentFeedback(DoctorAppointmentId,Feedback,EnteredBy,EnteredAtUTC) VALUES(?,'Other patron feedback',1,'2026-12-08 10:00:00')",[other.DoctorAppointmentId]);
    const [rows]=await db.query(recentFeedbackSQL(true,true),[1,'2026-12-14 23:59:59',1,'2026-12-14 23:59:59']);
    const group=rows.filter(r=>r.HospitalName==='Clinic A'&&r.Specialist==='Cardiology');
    assert.deepEqual(group.map(r=>r.Feedback),['Synthetic feedback 4','Synthetic feedback 3','Synthetic feedback 2']);
    assert(rows.some(r=>r.Feedback==='Other clinic feedback'));assert(!rows.some(r=>r.Feedback==='Other patron feedback'));
  });
 }finally{if(pool)await pool.end();await db.query(`DROP DATABASE IF EXISTS ${name}`);await db.end();}
});
