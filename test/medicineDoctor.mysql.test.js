const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const mysql=require('mysql2/promise');
const {createMedicineDoctorService,selectionFrom}=require('../src/services/medicineDoctor.service');
const socket=process.env.MEDICINE_DOCTOR_TEST_SOCKET;
test('medicine doctor links on isolated MySQL',{skip:!socket},async t=>{
 const db=await mysql.createConnection({socketPath:socket,user:'root',multipleStatements:true,dateStrings:true});
 const name='medicine_doctor_test_'+process.pid;let pool;
 try {
  await db.query(`CREATE DATABASE ${name} CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci`);await db.changeUser({database:name});
  const schema=fs.readFileSync(path.join(__dirname,'../../ELDARADB/CURRENT/railway-schema.sql'),'utf8');
  for(const table of ['AppointmentStatusMaster','DoctorSpecialityMaster','DoctorAppointment','MedicineTypeMaster','IntakeTypeMaster','MedicineScheduleMaster','MedicineMaster','MedicineSchedule','MedicineOCRData']){
   const definition=schema.match(new RegExp('CREATE TABLE `'+table+'` \\([\\s\\S]*?\\) ENGINE[^;]+;'))[0];await db.query(definition);
  }
  await db.query(schema.match(/CREATE PROCEDURE `USP_InsertMedicineSchedule`\([\s\S]*?END\$\$/)[0].slice(0,-2));
  const cols=async table=>(await db.query('SHOW COLUMNS FROM '+table))[0].map(r=>r.Field);
  await db.query("INSERT INTO AppointmentStatusMaster(StatusId,StatusName) VALUES(1,'Scheduled'),(2,'Completed'),(3,'Deleted')");
  await db.query("INSERT INTO DoctorSpecialityMaster VALUES(1,'General Medicine',1),(2,'Cardiology',1),(3,'Neurology',1)");
  await db.query("INSERT INTO MedicineTypeMaster(MedicineTypeId,MedicineTypeName,IsActive) VALUES(1,'Tablet',1)");
  await db.query("INSERT INTO IntakeTypeMaster(IntakeTypeId,IntakeTypeName,IsActive) VALUES(1,'After food',1)");
  await db.query("INSERT INTO MedicineScheduleMaster VALUES(1,'Morning','08:00',1,1,NOW()),(2,'Night','20:00',1,1,NOW())");
  await db.query(`INSERT INTO DoctorAppointment(DoctorAppointmentId,PatronId,AppointmentDate,AppointmentTime,DoctorName,Specialist,SpecialityID,HospitalName,Address,PhoneNumber,StatusId,CreatedBy) VALUES
   (1,10,'2026-12-01','10:00','Dr. Synthetic One','Cardiologist',2,'A','A','000',2,10),
   (2,10,'2026-12-02','09:00','Dr. Synthetic Two','Neurology',3,'B','B','111',1,10),
   (3,10,'2026-12-03','10:00','Deleted Doctor','Cardiology',2,'C','C','222',3,10),
   (4,30,'2026-12-03','10:00','Other Person','General Medicine',1,'D','D','333',1,30),
   (5,10,'2026-12-02','09:00','Dr. Synthetic Two','Neurology',3,'B','B','111',2,10)`);
  const call=async(connection,data)=>{
   const [rows]=await connection.query('CALL USP_InsertMedicineSchedule(?,?,?,?,?,?,?,?,?,?,?,?,?)',[
    data.patronId,data.medicineName,1,'2026-12-14','2026-12-15',1,2,JSON.stringify([1,2,3,4,5,6,7]),JSON.stringify([1,2]),1,null,data.createdBy,null]);return rows;
  };
  for(const patronId of [10,20,30])await call(db,{patronId,createdBy:patronId,medicineName:'Synthetic legacy'});
  // CURRENT may already include the new link fields. They are intentionally
  // backfilled and asserted separately; preserve every other original value.
  const originalMasterColumns=(await cols('MedicineMaster')).filter(c=>!['DoctorAppointmentId','SpecialityID','DoctorSelectionSource'].includes(c));
  const originalScheduleColumns=(await cols('MedicineSchedule')).filter(c=>c!=='SpecialityID');
  const [masters]=await db.query('SELECT * FROM MedicineMaster ORDER BY MedicineId'),[schedules]=await db.query('SELECT * FROM MedicineSchedule ORDER BY ScheduleId');
  const [[procedureBefore]]=await db.query('SHOW CREATE PROCEDURE USP_InsertMedicineSchedule');
  const migration=fs.readFileSync(path.join(__dirname,'../migrations/20261214_medicine_doctor_links.sql'),'utf8');
  assert.equal(migration,fs.readFileSync(path.join(__dirname,'../../ELDARADB/MIGRATIONS/2026-12-14-medicine-doctor-links.sql'),'utf8'));
  await db.query(migration);await db.query(migration);
  pool=mysql.createPool({socketPath:socket,user:'root',database:name,dateStrings:true,connectionLimit:4});
  const service=createMedicineDoctorService({pool});
  const rows=async table=>(await db.query('SELECT * FROM '+table+' ORDER BY '+(table==='MedicineMaster'?'MedicineId':'ScheduleId')))[0];
  const save=(patronId,selection,medicineName='Synthetic selected')=>{
   const data={patronId,createdBy:patronId,medicineName};return service.save(data,selection,c=>call(c,data));
  };
  await t.test('latest non-deleted appointment, tie-break and fallback preserve every original value and procedure',async()=>{
   const [m]=await db.query('SELECT PatronId,DoctorAppointmentId,SpecialityID,DoctorSelectionSource FROM MedicineMaster ORDER BY PatronId');
   assert.deepEqual(m,[{PatronId:10,DoctorAppointmentId:5,SpecialityID:3,DoctorSelectionSource:'legacy_appointment'},{PatronId:20,DoctorAppointmentId:null,SpecialityID:1,DoctorSelectionSource:'legacy_default'},{PatronId:30,DoctorAppointmentId:4,SpecialityID:1,DoctorSelectionSource:'legacy_appointment'}]);
   const select=(r,columns)=>Object.fromEntries(columns.map(c=>[c,r[c]]));
   assert.deepEqual((await rows('MedicineMaster')).map(r=>select(r,originalMasterColumns)),masters.map(r=>select(r,originalMasterColumns)));
   assert.deepEqual((await rows('MedicineSchedule')).map(r=>select(r,originalScheduleColumns)),schedules.map(r=>select(r,originalScheduleColumns)));
   assert((await rows('MedicineSchedule')).every(r=>r.SpecialityID===(r.PatronId===10?3:1)));
   assert.deepEqual((await db.query('SHOW CREATE PROCEDURE USP_InsertMedicineSchedule'))[0][0],procedureBefore);
  });
  await t.test('lookup scoped by person, newest duplicate only, alphabetical labels and no feedback exposure',async()=>{
   const list=await service.list(10);assert.equal(list.length,2);assert.equal(list[1].DoctorAppointmentId,5);
   assert.equal(list[0].label,'Dr. Synthetic One - Cardiology');
   assert(!list.some(r=>r.DoctorAppointmentId===3||r.DoctorAppointmentId===4));
   assert.deepEqual(await service.list(20),[]);assert(!Object.hasOwn(list[0],'Address'));
  });
  await t.test('doctor and OTC saves link every dose, ignore client specialty, and survive repeated migration',async()=>{
   await save(10,{type:'doctor',appointmentId:1});await save(10,{type:'otc',appointmentId:null});
   const [m]=await db.query("SELECT * FROM MedicineMaster WHERE DoctorSelectionSource IN ('selected_appointment','otc') ORDER BY MedicineId");
   assert.equal(m[0].SpecialityID,2);assert.equal(m[0].DoctorAppointmentId,1);
   assert.equal(m[1].SpecialityID,null);assert.equal(m[1].DoctorAppointmentId,null);
   for(const row of m){const [s]=await db.query('SELECT * FROM MedicineSchedule WHERE MedicineId=?',[row.MedicineId]);assert.equal(s.length,4);assert(s.every(d=>d.SpecialityID===row.SpecialityID&&d.NeedAlarm===1&&d.Dosage===2));}
   await db.query(migration);const [[otc]]=await db.query('SELECT DoctorSelectionSource,SpecialityID FROM MedicineMaster WHERE MedicineId=?',[m[1].MedicineId]);assert.deepEqual(otc,{DoctorSelectionSource:'otc',SpecialityID:null});
  });
  await t.test('cross-person, deleted/inactive doctors and malformed IDs rejected without inserts',async()=>{
   const n=(await rows('MedicineMaster')).length;
   for(const id of [3,4,999])await assert.rejects(save(10,{type:'doctor',appointmentId:id}),e=>e.status===400);
   await db.query('UPDATE DoctorSpecialityMaster SET IsActive=0 WHERE SpecialityID=2');await assert.rejects(save(10,{type:'doctor',appointmentId:1}),e=>e.status===400);await db.query('UPDATE DoctorSpecialityMaster SET IsActive=1 WHERE SpecialityID=2');
   assert.equal((await rows('MedicineMaster')).length,n);
   for(const input of [{doctorSelectionType:'doctor',doctorAppointmentId:'1'},{doctorSelectionType:'doctor',doctorAppointmentId:0},{doctorSelectionType:'otc',doctorAppointmentId:1},{doctorAppointmentId:1}])assert.throws(()=>selectionFrom(input),e=>e.status===400);
   assert.equal(selectionFrom({medicineName:'Old app'}),null);
  });
  await t.test('link failure rolls back master and doses; concurrent saves link only their own rows',async()=>{
   const beforeM=(await rows('MedicineMaster')).length,beforeS=(await rows('MedicineSchedule')).length;
   await db.query("CREATE TRIGGER reject_medicine_link BEFORE UPDATE ON MedicineMaster FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Synthetic failure'");
   await assert.rejects(save(10,{type:'doctor',appointmentId:1}),e=>e.status===503);
   assert.equal((await rows('MedicineMaster')).length,beforeM);assert.equal((await rows('MedicineSchedule')).length,beforeS);await db.query('DROP TRIGGER reject_medicine_link');
   await Promise.all([save(10,{type:'doctor',appointmentId:1},'Concurrent cardiology'),save(10,{type:'doctor',appointmentId:5},'Concurrent neurology')]);
   const [m]=await db.query("SELECT MedicineName,SpecialityID FROM MedicineMaster WHERE MedicineName LIKE 'Concurrent %' ORDER BY MedicineName");
   assert.deepEqual(m,[{MedicineName:'Concurrent cardiology',SpecialityID:2},{MedicineName:'Concurrent neurology',SpecialityID:3}]);
  });
 }finally{if(pool)await pool.end();await db.query(`DROP DATABASE IF EXISTS ${name}`);await db.end();}
});
