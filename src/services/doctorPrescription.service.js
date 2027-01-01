const crypto=require('node:crypto');
const {fail,number}=require('../utils/careWorkflow');
const {createRecordMetadataService,utcISO}=require('./recordMetadata.service');
const {preparePrescription}=require('./doctorPrescriptionImage');
const q=async(db,sql,args=[])=>(await db.query({sql,dateStrings:true},args))[0];
const hash=x=>crypto.createHash('sha256').update(x).digest('hex');
const available=async db=>(await q(db,`SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE()
 AND TABLE_NAME IN ('DoctorPrescription','DoctorPrescriptionCleanup')`)).length===2;
const appointment=async(db,id,lock=false)=>{
 const [row]=await q(db,`SELECT A.DoctorAppointmentId,A.PatronId,A.AppointmentDate,A.AppointmentTime,S.StatusName
  FROM DoctorAppointment A JOIN AppointmentStatusMaster S ON S.StatusId=A.StatusId
  WHERE A.DoctorAppointmentId=? AND S.StatusName<>'Deleted'${lock?' FOR UPDATE':''}`,[id]);
 if(!row)fail('Appointment not found.',404);return row;
};
const completed=row=>{
 const at=Date.parse(`${row.AppointmentDate}T${row.AppointmentTime}+05:30`);
 if(!Number.isFinite(at)||at>Date.now())fail('Feedback can be submitted only after the appointment date and time is completed.');
};
function createDoctorPrescriptionService({pool,storage,prepare=preparePrescription,feedback,authorize}) {
 const metadata=createRecordMetadataService({pool});
 const addFeedback=feedback||((id,text,actor,db)=>metadata.feedback(id,text,actor,db));
 let cleaning=false;
 return {
  async support(){return {version:1,available:await available(pool),maxBytesExclusive:1000000};},
  async decorate(rows,patronId){
   if(!rows.length||!await available(pool))return rows;
   const ids=rows.map(row=>row.DoctorAppointmentId);
   const current=await q(pool,`SELECT P.DoctorAppointmentId,P.Version,P.UploadedAtUTC FROM DoctorPrescription P
    JOIN DoctorAppointment A ON A.DoctorAppointmentId=P.DoctorAppointmentId
    WHERE A.PatronId=? AND P.PatronId=A.PatronId AND P.DoctorAppointmentId IN (${ids.map(()=>'?').join(',')})`,[patronId,...ids]);
   const map=new Map(current.map(r=>[String(r.DoctorAppointmentId),r]));
   return rows.map(r=>{const p=map.get(String(r.DoctorAppointmentId));return {...r,PrescriptionVersion:p?.Version||0,PrescriptionUploadedAtUTC:utcISO(p?.UploadedAtUTC)};});
  },
  async view(id,variant,version){
   id=number(id);if(!['thumb','image'].includes(variant))fail('Invalid prescription image request.');
   if(!await available(pool))fail('Prescription images are currently unavailable.',503);
   const owner=await appointment(pool,id);
   const [row]=await q(pool,'SELECT * FROM DoctorPrescription WHERE DoctorAppointmentId=?',[id]);
   if(row&&String(row.PatronId)!==String(owner.PatronId))fail('Prescription unavailable.',404);
   if(!row||Number(version)!==row.Version)fail('Prescription changed. Refresh appointments to view the current image.',409);
   return {url:await storage.url(variant==='thumb'?row.ThumbnailKey:row.ImageKey),version:row.Version};
  },
  async save(id,body,file,actor){
   id=number(id);actor=number(actor);
   if(!body||Object.keys(body).some(k=>!['Feedback','ExpectedVersion','UploadRequestId'].includes(k)))fail('Invalid prescription submission.');
   const text=body.Feedback;
   if(typeof text!=='string'||!text.trim()||text.length>500)fail('Feedback must contain 1 to 500 characters.');
   const expected=number(body.ExpectedVersion,0,2147483646),requestId=body.UploadRequestId;
   if(typeof requestId!=='string'||!/^\w{8}-\w{4}-4\w{3}-[89ab]\w{3}-\w{12}$/i.test(requestId))fail('Invalid upload request.');
   if(!await available(pool))fail('Prescription saving is not available yet. Nothing was saved.',503);
   const row=await appointment(pool,id);completed(row);
   if(authorize)await authorize(pool,actor,row.PatronId);
   const digest=hash(Buffer.concat([Buffer.from(text),Buffer.from([0]),file?.buffer||Buffer.alloc(0)]));
   const prefix=`pta/${row.PatronId}/doctor-prescriptions/${id}/${crypto.randomUUID()}`;
   const keys=[prefix+'/image.jpg',prefix+'/thumb.jpg'];
   const {image,thumbnail}=await prepare(file);
   // Register pending objects first, so a process interruption cannot orphan an upload.
   for(const key of keys)await q(pool,`INSERT INTO DoctorPrescriptionCleanup(ObjectKey,NextAttemptAtUTC)
     VALUES(?,DATE_ADD(UTC_TIMESTAMP(3),INTERVAL 1 DAY))`,[key]);
   let connection,committing=false,committed=false;
   try{
    await storage.put(keys[0],image);await storage.put(keys[1],thumbnail);
    connection=await pool.getConnection();await connection.beginTransaction();
    const currentAppointment=await appointment(connection,id,true);completed(currentAppointment);
    if(authorize)await authorize(connection,actor,currentAppointment.PatronId);
    if(String(currentAppointment.PatronId)!==String(row.PatronId))fail('Appointment changed. Please refresh.',409);
    const [current]=await q(connection,'SELECT * FROM DoctorPrescription WHERE DoctorAppointmentId=? FOR UPDATE',[id]);
    if(current?.UploadRequestId===requestId&&current.UploadedBy===actor){
     if(current.RequestDigest!==digest)fail('This upload request changed. Please choose the image again.',409);
     await connection.rollback();return {Message:'Feedback added successfully',PrescriptionVersion:current.Version};
    }
    if((current?.Version||0)!==expected)fail('The prescription was changed elsewhere. Refresh appointments before replacing it.',409);
    await addFeedback(id,text,actor,connection);
    const version=expected+1;
    await q(connection,`INSERT INTO DoctorPrescription(DoctorAppointmentId,PatronId,Version,ImageKey,ThumbnailKey,ImageBytes,ThumbnailBytes,
      UploadRequestId,RequestDigest,UploadedBy,UploadedAtUTC) VALUES(?,?,?,?,?,?,?,?,?,?,UTC_TIMESTAMP(3))
      ON DUPLICATE KEY UPDATE PatronId=VALUES(PatronId),Version=VALUES(Version),ImageKey=VALUES(ImageKey),ThumbnailKey=VALUES(ThumbnailKey),
      ImageBytes=VALUES(ImageBytes),ThumbnailBytes=VALUES(ThumbnailBytes),UploadRequestId=VALUES(UploadRequestId),
      RequestDigest=VALUES(RequestDigest),UploadedBy=VALUES(UploadedBy),UploadedAtUTC=VALUES(UploadedAtUTC)`,
     [id,row.PatronId,version,keys[0],keys[1],image.length,thumbnail.length,requestId,digest,actor]);
    if(current)for(const key of [current.ImageKey,current.ThumbnailKey])await q(connection,`INSERT INTO DoctorPrescriptionCleanup(ObjectKey,NextAttemptAtUTC)
      VALUES(?,UTC_TIMESTAMP(3)) ON DUPLICATE KEY UPDATE NextAttemptAtUTC=VALUES(NextAttemptAtUTC)`,[key]);
    await q(connection,'DELETE FROM DoctorPrescriptionCleanup WHERE ObjectKey IN (?,?)',keys);
    committing=true;await connection.commit();committed=true;
    return {Message:'Feedback added successfully',PrescriptionVersion:version};
   }catch(error){
    if(connection)await connection.rollback().catch(()=>{});
    if(error.status)throw error;
    fail('Prescription save could not be confirmed. Refresh appointments before retrying.',503);
   }finally{
    if(connection)connection.release();
    // On an uncertain commit, leave the one-day safety delay; cleanup rechecks current references.
    if(!committed&&!committing)for(const key of keys)await q(pool,'UPDATE DoctorPrescriptionCleanup SET NextAttemptAtUTC=UTC_TIMESTAMP(3) WHERE ObjectKey=?',[key]).catch(()=>{});
   }
  },
  async cleanup(){
   if(cleaning)return;cleaning=true;
   try{
    if(!await available(pool))return;
    // Deleted appointments cannot expose images. Retire their current objects without touching feedback.
    const deleted=await q(pool,`SELECT P.DoctorAppointmentId FROM DoctorPrescription P JOIN DoctorAppointment A ON A.DoctorAppointmentId=P.DoctorAppointmentId
      JOIN AppointmentStatusMaster S ON S.StatusId=A.StatusId WHERE S.StatusName='Deleted' OR P.PatronId<>A.PatronId LIMIT 10`);
    for(const row of deleted){const c=await pool.getConnection();try{
     await c.beginTransaction();
     const [state]=await q(c,`SELECT S.StatusName,A.PatronId FROM DoctorAppointment A JOIN AppointmentStatusMaster S ON S.StatusId=A.StatusId WHERE A.DoctorAppointmentId=? FOR UPDATE`,[row.DoctorAppointmentId]);
     const [p]=await q(c,'SELECT * FROM DoctorPrescription WHERE DoctorAppointmentId=? FOR UPDATE',[row.DoctorAppointmentId]);
     if(state?.StatusName!=='Deleted'&&p&&String(p.PatronId)===String(state.PatronId)){await c.rollback();continue;}
     if(p){for(const key of [p.ImageKey,p.ThumbnailKey])await q(c,`INSERT IGNORE INTO DoctorPrescriptionCleanup(ObjectKey,NextAttemptAtUTC) VALUES(?,UTC_TIMESTAMP(3))`,[key]);await q(c,'DELETE FROM DoctorPrescription WHERE DoctorAppointmentId=?',[row.DoctorAppointmentId]);}
     await c.commit();
    }catch(e){await c.rollback();throw e;}finally{c.release();}}
    const due=await q(pool,`SELECT ObjectKey FROM DoctorPrescriptionCleanup WHERE NextAttemptAtUTC<=UTC_TIMESTAMP(3)
      ORDER BY NextAttemptAtUTC LIMIT 20`);
    for(const {ObjectKey:key} of due){
     if(!storage.validKey(key))continue;
     const [active]=await q(pool,'SELECT DoctorAppointmentId FROM DoctorPrescription WHERE ImageKey=? OR ThumbnailKey=? LIMIT 1',[key,key]);
     if(active){await q(pool,'DELETE FROM DoctorPrescriptionCleanup WHERE ObjectKey=?',[key]);continue;}
     try{await storage.remove(key);await q(pool,'DELETE FROM DoctorPrescriptionCleanup WHERE ObjectKey=?',[key]);}
     catch{await q(pool,`UPDATE DoctorPrescriptionCleanup SET Attempts=Attempts+1,NextAttemptAtUTC=DATE_ADD(UTC_TIMESTAMP(3),INTERVAL 10 MINUTE) WHERE ObjectKey=?`,[key]);}
    }
   }finally{cleaning=false;}
  },
 };
}
module.exports={createDoctorPrescriptionService,available};
