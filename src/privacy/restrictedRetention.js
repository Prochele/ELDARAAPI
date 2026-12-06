const {randomUUID,createHash}=require('node:crypto');
const {calendarYearAfter,DPDP_CORE_EFFECTIVE_AT}=require('./retentionPolicy');
const {cryptoFromEnvironment}=require('./retentionCrypto');
const specs={
  WalkingLog:{keys:['ID'],subject:'UserID'},
  WalkingDailySnapshot:{keys:['UserID','SnapshotDate'],subject:'UserID'},
  WellnessCheckIn:{keys:['ID'],subject:'PatronID',children:[{table:'WellnessCheckInEdit',keys:['ID'],foreign:'CheckInID',parent:'ID'}]},
  WellnessAssistance:{keys:['ID'],subject:'PatronID'},
  DailyActivity:{keys:['DailyActivityId'],subject:'UserId'},
  DoctorAppointment:{keys:['DoctorAppointmentId'],subject:'PatronId'},
  Vitals:{keys:['VitalId'],subject:'PatronId'},
  CareAvailability:{keys:['ID'],subject:'CaretakerID'},
  CareLeave:{keys:['ID'],subject:'CaretakerID'},
  CareBlock:{keys:['OwnerID','OtherID'],subject:'OwnerID'},
};
const sqlDate=value=>new Date(value).toISOString().replace('T',' ').replace('Z','');
const get=(row,key)=>row[Object.keys(row).find(k=>k.toLowerCase()===key.toLowerCase())];
const q=async(c,sql,args=[])=>(await c.query({sql,dateStrings:true},args))[0];
const context=(kind,id)=>({version:1,kind,id});
const config=(options={})=>({enabled:options.enabled??process.env.RESTRICTED_RETENTION_ENABLED==='true',
  now:options.now??Date.now(),crypto:options.crypto,evidenceCrypto:options.evidenceCrypto});
const requireReady=options=>{
  const c=config(options);
  if(!c.enabled&&c.now>=DPDP_CORE_EFFECTIVE_AT)
    throw Object.assign(new Error('Record deletion is temporarily unavailable while required retention is configured. Contact ELDARA Customer Support.'),{status:503});
  if(c.enabled){c.crypto=c.crypto||cryptoFromEnvironment();c.evidenceCrypto=c.evidenceCrypto||cryptoFromEnvironment(process.env,'SECURITY_KEYRING_JSON');}
  return c;
};
const evidence=async(db,c,kind,subject,payload)=>{
  const id=randomUUID(),until=calendarYearAfter(c.now);
  await q(db,`INSERT INTO PrivacyEvidenceOutbox(EventID,Kind,SubjectID,EventAt,RetainUntil,PayloadEnvelope)
    VALUES(?,?,?,?,?,?)`,[id,kind,subject,sqlDate(c.now),sqlDate(until),JSON.stringify((c.evidenceCrypto||c.crypto).seal(
      {subjectId:subject,eventAt:sqlDate(c.now),retainUntil:sqlDate(until),data:payload},context(kind,id)))]);
  return id;
};
const inTransaction=async(pool,work)=>{
  const db=await pool.getConnection();
  try{await db.beginTransaction();const result=await work(db);await db.commit();return result;}
  catch(error){await db.rollback();throw error;}finally{db.release();}
};
// Conditions and table names are exclusively fixed application code, never HTTP inputs.
// Snapshot/archive/evidence and primary deletion commit or roll back together.
const retainedDelete=async(pool,{table,where,args=[],limit=500,mutate,connection},options={})=>{
  const spec=specs[table];
  if(!spec||typeof where!=='string'||/;|--|\/\*/.test(where)||!Number.isInteger(limit)||limit<1||limit>500)
    throw Error('Unsupported retained deletion plan.');
  const c=requireReady(options),sql=`DELETE FROM ${table} WHERE ${where} LIMIT ${limit}`;
  if(!c.enabled)return mutate?mutate(connection||pool):(connection||pool).query({sql,dateStrings:true},args);
  const run=async db=>{
    await q(db,'SELECT ID FROM RetentionMutex WHERE ID=1 FOR UPDATE');
    const rows=await q(db,`SELECT * FROM \`${table}\` WHERE ${where} LIMIT ${limit} FOR UPDATE`,args);
    const captured=[];
    for(const row of rows){
      const subject=Number(get(row,spec.subject));if(!Number.isSafeInteger(subject)||subject<=0)throw Error('Retention subject is not resolved.');
      captured.push({table,row,subject,keys:Object.fromEntries(spec.keys.map(k=>[k,get(row,k)]))});
    }
    for(const child of spec.children||[]){
      const ids=rows.map(row=>get(row,child.parent));if(!ids.length)continue;
      const children=await q(db,`SELECT * FROM \`${child.table}\` WHERE \`${child.foreign}\` IN (${ids.map(()=>'?').join(',')}) LIMIT 10001 FOR UPDATE`,ids);
      if(children.length>10000)throw Error('Retention requires a reviewed batch size.');
      for(const row of children){
        const parent=rows.find(r=>String(get(r,child.parent))===String(get(row,child.foreign)));
        captured.push({table:child.table,row,subject:Number(get(parent,spec.subject)),keys:Object.fromEntries(child.keys.map(k=>[k,get(row,k)]))});
      }
    }
    // Encrypt before mutation too, so an invalid/missing key cannot erase rows.
    if(captured.some(item=>Buffer.byteLength(JSON.stringify(item))>262144)||captured.reduce((size,item)=>size+Buffer.byteLength(JSON.stringify(item)),0)>8388608)
      throw Object.assign(new Error('This record requires a smaller reviewed retention batch.'),{status:503});
    const archives=c.now>=DPDP_CORE_EFFECTIVE_AT?captured.map(item=>{
      const id=randomUUID();return {...item,id,envelope:c.crypto.seal({subjectId:item.subject,table:item.table,keys:item.keys,row:item.row,
        capturedAt:sqlDate(c.now),retainUntil:sqlDate(calendarYearAfter(c.now))},context('CARE',id))};
    }):[];
    const result=mutate?await mutate(db):rows.length?await db.query(
      `DELETE FROM \`${table}\` WHERE ${rows.map(()=>`(${spec.keys.map(k=>`\`${k}\`=?`).join(' AND ')})`).join(' OR ')}`,
      rows.flatMap(row=>spec.keys.map(k=>get(row,k)))):[{affectedRows:0},[]];
    // Stored-procedure failure/no-op must not create a false deletion journal.
    const remainingKeys=new Map();
    for(const name of new Set(captured.map(item=>item.table))){
      const items=captured.filter(item=>item.table===name),names=Object.keys(items[0].keys);
      const remaining=await q(db,`SELECT ${names.map(k=>`\`${k}\``).join(',')} FROM \`${name}\` WHERE ${items.map(()=>`(${names.map(k=>`\`${k}\`=?`).join(' AND ')})`).join(' OR ')}`,
        items.flatMap(item=>Object.values(item.keys)));
      remainingKeys.set(name,new Set(remaining.map(row=>JSON.stringify(names.map(k=>String(get(row,k)))))));
    }
    for(const item of captured){
      if(remainingKeys.get(item.table).has(JSON.stringify(Object.values(item.keys).map(String))))continue;
      const saved=archives.find(a=>a.table===item.table&&JSON.stringify(a.keys)===JSON.stringify(item.keys));
      if(saved)await q(db,`INSERT INTO RetentionArchive(ArchiveID,SubjectID,EntityTable,CapturedAt,RetainUntil,PayloadEnvelope) VALUES(?,?,?,?,?,?)`,
        [saved.id,item.subject,item.table,sqlDate(c.now),sqlDate(calendarYearAfter(c.now)),JSON.stringify(saved.envelope)]);
      await evidence(db,c,'DELETE',item.subject,{table:item.table,keys:item.keys,
        ...(saved?{retainedCopy:{archiveId:saved.id,subjectId:item.subject,table:item.table,capturedAt:sqlDate(c.now),
          retainUntil:sqlDate(calendarYearAfter(c.now)),envelope:saved.envelope}}:{})});
    }
    return result;
  };
  return connection?run(connection):inTransaction(pool,run);
};
const deferFileDeletion=async(pool,fileId,userId,options={})=>{
  const c=requireReady(options);if(!c.enabled||c.now<DPDP_CORE_EFFECTIVE_AT)return false;
  return inTransaction(pool,async db=>{
    await q(db,'SELECT ID FROM RetentionMutex WHERE ID=1 FOR UPDATE');
    const [row]=await q(db,'SELECT * FROM filestorage WHERE file_id=? AND is_deleted=0 FOR UPDATE',[fileId]);
    if(!row)throw Object.assign(new Error('File not found.'),{status:404});
    const subject=Number(row.entity_id);
    if(row.entity_type.toLowerCase()!=='pta'||!Number.isSafeInteger(subject)||subject<=0||!row.s3_key.startsWith(`pta/${subject}/`))
      throw Object.assign(new Error('This file needs a reviewed retention decision.'),{status:409});
    const id=randomUUID();
    const storeFingerprint=options.objectStoreFingerprint||(process.env.AWS_BUCKET?createHash('sha256').update(process.env.AWS_BUCKET).digest('hex'):null);
    if(!storeFingerprint)throw Error('Confirm the clinical object store before retaining this file.');
    const envelope=c.crypto.seal({s3Key:row.s3_key,subjectId:subject,fileId:Number(fileId),storeFingerprint,retainUntil:sqlDate(calendarYearAfter(c.now))},context('FILE',id));
    await q(db,`INSERT INTO RetainedObject(RetainedObjectID,FileID,SubjectID,DeletedAt,RetainUntil,PayloadEnvelope) VALUES(?,?,?,?,?,?)`,
      [id,fileId,subject,sqlDate(c.now),sqlDate(calendarYearAfter(c.now)),JSON.stringify(envelope)]);
    const [result]=await db.query('CALL sp_delete_file(?,?)',[fileId,userId]);
    if(result[0]?.[0]?.success!==1)throw Error('File retirement was not confirmed.');
    await evidence(db,c,'FILE_DELETE',subject,{fileId:Number(fileId),retainedJob:{id,deletedAt:sqlDate(c.now),retainUntil:sqlDate(calendarYearAfter(c.now)),envelope}});
    return true;
  });
};
const patchSpecs={UserMaster:{keys:['UserID'],subject:'UserID',fields:['StatusID']},
  filestorage:{keys:['file_id'],subject:'entity_id',fields:['is_deleted','is_active']},
  MedicineMaster:{keys:['MedicineId'],subject:'PatronId',fields:['IsDeleted']},
  DoctorAppointment:{keys:['DoctorAppointmentId'],subject:'PatronId',fields:['StatusId']}};
const journalPatch=async(pool,{table,where,args=[],mutate},options={})=>{
  const spec=patchSpecs[table];if(!spec||/;|--|\/\*/.test(where))throw Error('Unsupported retirement plan.');
  const c=config(options);if(!c.enabled)return mutate(pool);
  Object.assign(c,requireReady(options));
  return inTransaction(pool,async db=>{
    await q(db,'SELECT ID FROM RetentionMutex WHERE ID=1 FOR UPDATE');
    const columns=[...new Set([...spec.keys,spec.subject,...spec.fields])];
    const before=await q(db,`SELECT ${columns.map(k=>`\`${k}\``).join(',')} FROM \`${table}\` WHERE ${where} LIMIT 501 FOR UPDATE`,args);
    if(before.length>500)throw Error('Retirement requires a reviewed batch.');
    const result=await mutate(db);
    for(const row of before){
      const keys=Object.fromEntries(spec.keys.map(k=>[k,get(row,k)]));
      const [after]=await q(db,`SELECT ${spec.fields.map(k=>`\`${k}\``).join(',')} FROM \`${table}\` WHERE ${spec.keys.map(k=>`\`${k}\`=?`).join(' AND ')}`,Object.values(keys));
      if(after&&spec.fields.some(k=>String(get(row,k))!==String(get(after,k))))await evidence(db,c,'ROW_PATCH',Number(get(row,spec.subject)),
        {table,keys,changes:Object.fromEntries(spec.fields.map(k=>[k,get(after,k)]))});
    }
    return result;
  });
};
module.exports={retainedDelete,deferFileDeletion,journalPatch,patchSpecs,requireReady,evidence,sqlDate,context,inTransaction,specs};
