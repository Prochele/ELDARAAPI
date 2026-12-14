const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const mysql=require('mysql2/promise'),sharp=require('sharp');
const {createDoctorPrescriptionService}=require('../src/services/doctorPrescription.service');
const {createRecordMetadataService}=require('../src/services/recordMetadata.service');
const socket=process.env.DOCTOR_PRESCRIPTION_TEST_SOCKET;
test('prescription replacement and feedback history on isolated MySQL',{skip:!socket},async t=>{
 const db=await mysql.createConnection({socketPath:socket,user:'root',multipleStatements:true,dateStrings:true});
 const name='doctor_prescription_test_'+process.pid;let pool;
 try{
  await db.query(`CREATE DATABASE ${name} CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci`);await db.changeUser({database:name});
  const schema=fs.readFileSync(path.join(__dirname,'../../ELDARADB/CURRENT/railway-schema.sql'),'utf8');
  for(const table of ['AppointmentStatusMaster','DoctorSpecialityMaster','DoctorAppointment'])await db.query(schema.match(new RegExp('CREATE TABLE `'+table+'` \\([\\s\\S]*?\\) ENGINE[^;]+;'))[0]);
  await db.query('CREATE TABLE UserMaster(UserID BIGINT PRIMARY KEY,FirstName VARCHAR(50),LastName VARCHAR(50)); INSERT INTO UserMaster VALUES(1,\'Synthetic\',\'Admin\')');
  await db.query(fs.readFileSync(path.join(__dirname,'../migrations/20261213_doctor_feedback_history.sql'),'utf8'));
  const migration=fs.readFileSync(path.join(__dirname,'../migrations/20261214_doctor_prescriptions.sql'),'utf8');
  assert.equal(migration,fs.readFileSync(path.join(__dirname,'../../ELDARADB/MIGRATIONS/2026-12-14-doctor-prescriptions.sql'),'utf8'));
  await db.query(migration);await db.query(migration);
  await db.query("INSERT INTO AppointmentStatusMaster(StatusId,StatusName) VALUES(1,'Scheduled'),(2,'Completed'),(3,'Deleted')");
  await db.query(`INSERT INTO DoctorAppointment(DoctorAppointmentId,PatronId,AppointmentDate,AppointmentTime,DoctorName,Feedback,StatusId,CreatedBy) VALUES
    (1,10,'2020-01-01','10:00','Synthetic Doctor','Legacy note',2,1),(2,20,'2099-01-01','10:00','Future Doctor',NULL,1,1)`);
  pool=mysql.createPool({socketPath:socket,user:'root',database:name,dateStrings:['DATE'],connectionLimit:4});
  const objects=new Map();let putFails=false,removeFails=false,revokeDuringSave=false;
  const storage={validKey:k=>k.startsWith('pta/')&&k.includes('/doctor-prescriptions/'),put:async(k,v)=>{if(putFails)throw Error('Synthetic storage failure');objects.set(k,v);},url:async k=>'https://example.invalid/'+k,remove:async k=>{if(removeFails)throw Error('Synthetic removal failure');objects.delete(k);}};
  const service=createDoctorPrescriptionService({pool,storage,prepare:async f=>({image:f.buffer,thumbnail:f.buffer}),
   authorize:async db=>{if(revokeDuringSave&&typeof db.getConnection!=='function')require('../src/utils/careWorkflow').fail('Access revoked',403);}});
  const metadata=createRecordMetadataService({pool});
  const a=await sharp({create:{width:10,height:20,channels:3,background:'#fff'}}).jpeg().toBuffer();
  const b=await sharp({create:{width:10,height:20,channels:3,background:'#aaa'}}).jpeg().toBuffer();
  const file=buffer=>({buffer,mimetype:'image/jpeg'});
  const requestA={Feedback:'First photo feedback',ExpectedVersion:'0',UploadRequestId:crypto.randomUUID()};
  const requestB={Feedback:'Replacement photo feedback',ExpectedVersion:'1',UploadRequestId:crypto.randomUUID()};
  const current=async()=>(await db.query('SELECT * FROM DoctorPrescription WHERE DoctorAppointmentId=1'))[0][0];
  const history=async()=>(await db.query('SELECT Feedback FROM DoctorAppointmentFeedback ORDER BY FeedbackId'))[0].map(r=>r.Feedback);
  let first;
  await t.test('first optional upload preserves legacy feedback and records current image metadata',async()=>{
   assert.equal((await service.support()).available,true);
   const saved=await Promise.all([service.save(1,requestA,file(a),1),service.save(1,requestA,file(a),1)]);
   assert(saved.every(r=>r.PrescriptionVersion===1));first=await current();
   assert.equal(first.ImageBytes,a.length);assert.equal(first.UploadedBy,1);assert(first.UploadedAtUTC);
   assert.deepEqual(await history(),['Legacy note','First photo feedback']);
   const [[old]]=await db.query('SELECT Feedback FROM DoctorAppointment WHERE DoctorAppointmentId=1');assert.equal(old.Feedback,'Legacy note');
   const rows=await service.decorate([{DoctorAppointmentId:1}],10);assert.equal(rows[0].PrescriptionVersion,1);
   assert((await service.view(1,'thumb',1)).url.startsWith('https://example.invalid/'));
  });
  await t.test('text-only feedback keeps image and its upload date unchanged',async()=>{
   await metadata.feedback(1,'Text only feedback',1);const after=await current();
   assert.deepEqual(after,first);assert.deepEqual(await history(),['Legacy note','First photo feedback','Text only feedback']);
  });
  await t.test('new image replaces current preview; retry never duplicates feedback or reverts newer images',async()=>{
   assert.equal((await service.save(1,requestB,file(b),1)).PrescriptionVersion,2);const second=await current();assert.notEqual(second.ImageKey,first.ImageKey);
   await service.save(1,requestB,file(b),1);assert.deepEqual(await current(),second);
   assert.deepEqual(await history(),['Legacy note','First photo feedback','Text only feedback','Replacement photo feedback']);
   await assert.rejects(service.save(1,requestA,file(a),1),e=>e.status===409);assert.deepEqual(await current(),second);
   await assert.rejects(service.view(1,'image',1),e=>e.status===409);
   removeFails=true;await service.cleanup();const [[pending]]=await db.query('SELECT COUNT(*) n FROM DoctorPrescriptionCleanup');assert(pending.n>0);
   removeFails=false;await db.query('UPDATE DoctorPrescriptionCleanup SET NextAttemptAtUTC=UTC_TIMESTAMP(3)');await service.cleanup();
   assert.equal(objects.size,2);assert(objects.has(second.ImageKey));assert(!objects.has(first.ImageKey));
  });
  await t.test('storage and transactional failures preserve current image and feedback; future and invalid requests rejected',async()=>{
   const before=await current(),notes=await history();const next={Feedback:'Must roll back',ExpectedVersion:'2',UploadRequestId:crypto.randomUUID()};
   putFails=true;await assert.rejects(service.save(1,next,file(a),1),e=>e.status===503);putFails=false;
   await db.query("CREATE TRIGGER reject_prescription BEFORE UPDATE ON DoctorPrescription FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Synthetic failure'");
   await assert.rejects(service.save(1,next,file(a),1),e=>e.status===503);await db.query('DROP TRIGGER reject_prescription');
   assert.deepEqual(await current(),before);assert.deepEqual(await history(),notes);
   await assert.rejects(service.save(2,next,file(a),1),e=>e.status===400);
   await assert.rejects(service.save(1,{...next,Feedback:''},file(a),1),e=>e.status===400);
   await assert.rejects(service.save(1,{...next,PatronId:20},file(a),1),e=>e.status===400);
   await service.cleanup();assert.equal(objects.size,2);
  });
  await t.test('access revoked during upload cannot save feedback or replace the image',async()=>{
   const before=await current(),notes=await history();revokeDuringSave=true;
   await assert.rejects(service.save(1,{Feedback:'Revoked access',ExpectedVersion:'2',UploadRequestId:crypto.randomUUID()},file(a),1),e=>e.status===403);
   revokeDuringSave=false;assert.deepEqual(await current(),before);assert.deepEqual(await history(),notes);await service.cleanup();assert.equal(objects.size,2);
  });
  await t.test('a reassigned appointment cannot expose the original person prescription',async()=>{
   await db.query('UPDATE DoctorAppointment SET PatronId=30 WHERE DoctorAppointmentId=1');
   await assert.rejects(service.view(1,'image',2),e=>e.status===404);
   const list=await service.decorate([{DoctorAppointmentId:1}],30);assert.equal(list[0].PrescriptionVersion,0);
   await db.query('UPDATE DoctorAppointment SET PatronId=10 WHERE DoctorAppointmentId=1');
  });
  await t.test('deleted appointment stops image access and cleanup removes only its prescription objects',async()=>{
   const notes=await history();await db.query('UPDATE DoctorAppointment SET StatusId=3 WHERE DoctorAppointmentId=1');
   await assert.rejects(service.view(1,'image',2),e=>e.status===404);await service.cleanup();
   assert.equal(await current(),undefined);assert.equal(objects.size,0);assert.deepEqual(await history(),notes);
  });
 }finally{if(pool)await pool.end();await db.query(`DROP DATABASE IF EXISTS ${name}`);await db.end();}
});
