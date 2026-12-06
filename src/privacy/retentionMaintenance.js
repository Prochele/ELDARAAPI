const {randomUUID}=require('node:crypto');
const {calendarYearAfter}=require('./retentionPolicy');
const {evidence,sqlDate,context,inTransaction}=require('./restrictedRetention');
const {digest}=require('./evidenceStore');
const q=async(c,sql,args=[])=>(await c.query({sql,dateStrings:true},args))[0];
const held=async(db,subject,category,now)=>{
  const [row]=await q(db,`SELECT COUNT(*) n FROM RetentionHold WHERE ReleasedAt IS NULL AND
    (SubjectID IS NULL OR SubjectID=?) AND Category IN (?, 'ALL') AND (HoldUntil IS NULL OR HoldUntil>?)`,[subject,category,sqlDate(now)]);
  return Number(row.n)>0;
};
const createRetentionMaintenance=(pool,{crypto,evidenceCrypto=crypto,store,eraseObjects,clock=()=>Date.now()}={})=>{
  const publish=async()=>{
    const batch=await inTransaction(pool,async db=>{
      const [pending]=await q(db,"SELECT * FROM PrivacyEvidenceBatch WHERE State='PENDING' ORDER BY CreatedAt LIMIT 1 FOR UPDATE");
      if(pending)return pending;
      const [first]=await q(db,'SELECT SubjectID,Kind FROM PrivacyEvidenceOutbox WHERE PublishedAt IS NULL AND BatchID IS NULL ORDER BY Sequence LIMIT 1 FOR UPDATE');
      if(!first)return null;
      // One subject/category per batch: a person's hold must not indefinitely
      // preserve unrelated users' records in the same encrypted object.
      let events=await q(db,"SELECT * FROM PrivacyEvidenceOutbox WHERE PublishedAt IS NULL AND BatchID IS NULL AND SubjectID <=> ? AND (Kind='SECURITY')=? ORDER BY Sequence LIMIT 100 FOR UPDATE",[first.SubjectID,first.Kind==='SECURITY'?1:0]);
      while(events.length>1&&Buffer.byteLength(JSON.stringify(events))>600000)events=events.slice(0,-1);
      const now=clock(),id=randomUUID();
      // DATETIME may be returned as Date objects or UTC strings, depending on the pool.
      const expiry=events.reduce((max,e)=>Math.max(max,e.RetainUntil instanceof Date?e.RetainUntil.getTime():Date.parse(e.RetainUntil+'Z')),0);
      const body=Buffer.from(JSON.stringify(evidenceCrypto.seal({version:1,events},context('BATCH',id))));
      const key=`eldara-security/v1/${new Date(now).toISOString().slice(0,10)}/${id}.json`,hash=digest(body);
      await q(db,`INSERT INTO PrivacyEvidenceBatch(BatchID,CreatedAt,RetainUntil,ObjectKey,ContentHash,ObjectBody) VALUES(?,?,?,?,?,?)`,
        [id,sqlDate(now),sqlDate(expiry),key,hash,body]);
      await q(db,`UPDATE PrivacyEvidenceOutbox SET BatchID=? WHERE EventID IN (${events.map(()=>'?').join(',')})`,[id,...events.map(e=>e.EventID)]);
      return {BatchID:id,ObjectKey:key,ContentHash:hash,ObjectBody:body,RetainUntil:sqlDate(expiry)};
    });
    if(!batch)return {published:0};
    await store.put(batch.ObjectKey,Buffer.from(batch.ObjectBody),batch.ContentHash,{retainUntil:batch.RetainUntil+'Z'});
    await inTransaction(pool,async db=>{
      await q(db,"UPDATE PrivacyEvidenceBatch SET State='PUBLISHED' WHERE BatchID=? AND State='PENDING'",[batch.BatchID]);
      await q(db,'UPDATE PrivacyEvidenceOutbox SET PublishedAt=COALESCE(PublishedAt,?) WHERE BatchID=?',[sqlDate(clock()),batch.BatchID]);
    });
    return {published:1,batchId:batch.BatchID};
  };
  const purgeArchives=()=>inTransaction(pool,async db=>{
    await q(db,'SELECT ID FROM RetentionMutex WHERE ID=1 FOR UPDATE');
    const now=clock(),items=await q(db,`SELECT A.* FROM RetentionArchive A WHERE RetainUntil<=? AND NOT EXISTS(SELECT 1 FROM RetentionHold H WHERE (H.SubjectID IS NULL OR H.SubjectID=A.SubjectID) AND H.Category IN ('CARE','ALL') AND H.ReleasedAt IS NULL AND (H.HoldUntil IS NULL OR H.HoldUntil>?)) ORDER BY RetainUntil LIMIT 100 FOR UPDATE`,[sqlDate(now),sqlDate(now)]);
    let purged=0;
    for(const item of items){if(await held(db,item.SubjectID,'CARE',now))continue;
      const value=crypto.open(item.PayloadEnvelope,context('CARE',item.ArchiveID));
      if(Number(value.subjectId)!==Number(item.SubjectID)||value.table!==item.EntityTable)throw Error('Archive identity does not match protected content.');
      const floor=Date.parse(value.retainUntil+'Z');if(!Number.isFinite(floor))throw Error('Protected archive retention date is invalid.');
      if(floor>now)continue;
      await q(db,'DELETE FROM RetentionArchive WHERE ArchiveID=?',[item.ArchiveID]);
      await evidence(db,{crypto,evidenceCrypto,now},'ARCHIVE_PURGE',item.SubjectID,{archiveId:item.ArchiveID});purged++;
    }
    return {purged};
  });
  const purgeFiles=()=>inTransaction(pool,async db=>{
    await q(db,'SELECT ID FROM RetentionMutex WHERE ID=1 FOR UPDATE');
    const now=clock(),items=await q(db,`SELECT A.* FROM RetainedObject A WHERE PurgedAt IS NULL AND RetainUntil<=? AND NOT EXISTS(SELECT 1 FROM RetentionHold H WHERE (H.SubjectID IS NULL OR H.SubjectID=A.SubjectID) AND H.Category IN ('CARE','ALL') AND H.ReleasedAt IS NULL AND (H.HoldUntil IS NULL OR H.HoldUntil>?)) ORDER BY RetainUntil LIMIT 20 FOR UPDATE`,[sqlDate(now),sqlDate(now)]);
    let purged=0;
    for(const item of items){
      if(await held(db,item.SubjectID,'CARE',now))continue;
      if(typeof eraseObjects!=='function')throw Error('Configure the reviewed object-store eraser.');
      const value=crypto.open(item.PayloadEnvelope,context('FILE',item.RetainedObjectID)),{s3Key}=value;
      if(Number(value.subjectId)!==Number(item.SubjectID)||Number(value.fileId)!==Number(item.FileID))throw Error('Retained file identity is inconsistent.');
      if(!eraseObjects.storeFingerprint||value.storeFingerprint!==eraseObjects.storeFingerprint)throw Error('Retained file object store does not match the reviewed destination.');
      const floor=Date.parse(value.retainUntil+'Z');if(!Number.isFinite(floor))throw Error('Protected file retention date is invalid.');
      if(floor>now)continue;
      const [refs]=await q(db,`SELECT COUNT(*) n FROM filestorage WHERE s3_key=? AND (file_id<>? OR is_deleted=0)`,[s3Key,item.FileID]);
      if(Number(refs.n))continue;
      const [shared]=await q(db,'SELECT COUNT(*) n FROM MedicineMaster WHERE FileId=? AND PatronId<>?',[item.FileID,item.SubjectID]);
      if(Number(shared.n))continue;
      const result=await eraseObjects({userId:item.SubjectID,files:[{file_id:item.FileID,s3_key:s3Key}]});
      if(result?.verified!==true)throw Error('File erasure not confirmed; preserve the pending job.');
      await q(db,'UPDATE MedicineMaster SET FileId=NULL WHERE FileId=? AND PatronId=?',[item.FileID,item.SubjectID]);
      await q(db,'DELETE FROM filestorage WHERE file_id=? AND is_deleted=1',[item.FileID]);
      // No object key remains in the completed row; only minimal case evidence.
      await q(db,'UPDATE RetainedObject SET PurgedAt=?,PayloadEnvelope=? WHERE RetainedObjectID=?',[sqlDate(now),JSON.stringify(crypto.seal({purged:true},context('FILE',item.RetainedObjectID))),item.RetainedObjectID]);
      await evidence(db,{crypto,evidenceCrypto,now},'FILE_DELETE',item.SubjectID,{fileId:item.FileID,purged:true});purged++;
    }
    return {purged};
  });
  const purgeEvidence=async()=>{
    const now=clock(),items=await q(pool,`SELECT B.* FROM PrivacyEvidenceBatch B WHERE B.State='PUBLISHED' AND B.RetainUntil<=?
      AND NOT EXISTS(SELECT 1 FROM PrivacyEvidenceOutbox E JOIN RetentionHold H ON (H.SubjectID IS NULL OR H.SubjectID=E.SubjectID)
        WHERE E.BatchID=B.BatchID AND H.ReleasedAt IS NULL AND (H.HoldUntil IS NULL OR H.HoldUntil>?)
        AND (H.Category='ALL' OR E.Kind='SECURITY' AND H.Category='SECURITY' OR E.Kind<>'SECURITY' AND H.Category IN ('CARE','EVIDENCE')))
      ORDER BY B.RetainUntil LIMIT 20`,[sqlDate(now),sqlDate(now)]);
    let purged=0;
    for(const item of items)await inTransaction(pool,async db=>{
      await q(db,'SELECT ID FROM RetentionMutex WHERE ID=1 FOR UPDATE');
      const [batch]=await q(db,"SELECT * FROM PrivacyEvidenceBatch WHERE BatchID=? AND State='PUBLISHED' FOR UPDATE",[item.BatchID]);
      if(!batch)return;
      const protectedBatch=evidenceCrypto.open(JSON.parse(Buffer.from(batch.ObjectBody).toString('utf8')),context('BATCH',batch.BatchID));
      const minimum=Math.max(...protectedBatch.events.map(event=>Date.parse(event.RetainUntil+'Z')));
      if(!Number.isFinite(minimum))throw Error('Evidence retention dates are invalid.');
      if(now<minimum)return;
      const events=await q(db,'SELECT DISTINCT SubjectID,Kind FROM PrivacyEvidenceOutbox WHERE BatchID=? FOR UPDATE',[batch.BatchID]);
      for(const event of events)if(await held(db,event.SubjectID,event.Kind==='SECURITY'?'SECURITY':'EVIDENCE',now)||
        event.Kind!=='SECURITY'&&await held(db,event.SubjectID,'CARE',now))return;
      // Empty event inventory is not sufficient evidence to delete an object.
      if(!events.length)throw Error('Evidence batch inventory is incomplete.');
      await store.erase(batch.ObjectKey);
      await q(db,'DELETE FROM PrivacyEvidenceOutbox WHERE BatchID=?',[batch.BatchID]);
      await q(db,"UPDATE PrivacyEvidenceBatch SET State='PURGED',ObjectBody=NULL,PurgedAt=? WHERE BatchID=?",[sqlDate(now),batch.BatchID]);purged++;
    });
    return {purged};
  };
  const purgeClosedEvidence=()=>inTransaction(pool,async db=>{
    await q(db,'SELECT ID FROM RetentionMutex WHERE ID=1 FOR UPDATE');
    const now=clock(),ends=await q(db,`SELECT E.* FROM PrivacyProcessingEnd E WHERE ReopenedAt IS NULL AND PurposeEndedAt<=DATE_SUB(?,INTERVAL 1 YEAR) AND NOT EXISTS(SELECT 1 FROM UserMaster U WHERE U.UserID=E.SubjectID AND U.StatusID=1) AND NOT EXISTS(SELECT 1 FROM RetentionHold H WHERE (H.SubjectID IS NULL OR H.SubjectID=E.SubjectID) AND H.Category IN ('EVIDENCE','ALL') AND H.ReleasedAt IS NULL AND (H.HoldUntil IS NULL OR H.HoldUntil>?)) AND NOT EXISTS(SELECT 1 FROM PrivacyRequest R WHERE R.UserID=E.SubjectID AND (R.State NOT IN ('COMPLETED','CANCELLED','REJECTED') OR R.UpdatedAt>DATE_SUB(?,INTERVAL 1 YEAR))) ORDER BY PurposeEndedAt LIMIT 20 FOR UPDATE`,[sqlDate(clock()),sqlDate(clock()),sqlDate(clock())]);
    let purged=0;
    const stamp=value=>value instanceof Date?value.getTime():Date.parse(value+'Z');
    for(const end of ends){
      const [subject]=await q(db,'SELECT StatusID FROM UserMaster WHERE UserID=? FOR UPDATE',[end.SubjectID]);
      if(Number(subject?.StatusID)===1||await held(db,end.SubjectID,'EVIDENCE',now))continue;
      const requests=await q(db,'SELECT RequestID,State,UpdatedAt FROM PrivacyRequest WHERE UserID=? FOR UPDATE',[end.SubjectID]);
      if(requests.some(r=>!['COMPLETED','CANCELLED','REJECTED'].includes(r.State)))continue;
      const [latest]=await q(db,'SELECT MAX(RecordedAt) at FROM PrivacyConsent WHERE UserID=?',[end.SubjectID]);
      const last=Math.max(stamp(end.PurposeEndedAt),latest?.at?stamp(latest.at):0,...requests.map(r=>stamp(r.UpdatedAt)));
      if(Date.parse(calendarYearAfter(last))>now)continue;
      // Preserve a replayable minimal erasure decision independently of the
      // closed case rows before removing their personal text and evidence.
      await evidence(db,{crypto,evidenceCrypto,now},'PRIVACY_PURGE',end.SubjectID,{subjectId:Number(end.SubjectID),requestIds:requests.map(r=>r.RequestID)});
      for(const request of requests){
        await q(db,'DELETE FROM PrivacyFulfilment WHERE RequestID=?',[request.RequestID]);
        await q(db,'DELETE FROM PrivacyRequestEvent WHERE RequestID=?',[request.RequestID]);
        await q(db,'DELETE FROM PrivacyRequest WHERE RequestID=?',[request.RequestID]);
      }
      for(const table of ['PrivacyConsent','PrivacyPreferenceEvent','PrivacyPreference'])await q(db,`DELETE FROM ${table} WHERE UserID=?`,[end.SubjectID]);
      await q(db,'DELETE FROM CareAuthority WHERE PatronID=?',[end.SubjectID]);
      await q(db,'DELETE FROM PrivacyProcessingEnd WHERE SubjectID=?',[end.SubjectID]);purged++;
    }
    return {purged};
  });
  const purgeCompletedJobs=()=>inTransaction(pool,async db=>{
    await q(db,'SELECT ID FROM RetentionMutex WHERE ID=1 FOR UPDATE');
    const now=clock(),items=await q(db,'SELECT RetainedObjectID,SubjectID,PurgedAt FROM RetainedObject WHERE PurgedAt<=DATE_SUB(?,INTERVAL 1 YEAR) LIMIT 100 FOR UPDATE',[sqlDate(now)]);
    let purged=0;
    for(const item of items){
      if(Date.parse(calendarYearAfter(item.PurgedAt+'Z'))>now||await held(db,item.SubjectID,'EVIDENCE',now)||await held(db,item.SubjectID,'CARE',now))continue;
      await q(db,'DELETE FROM RetainedObject WHERE RetainedObjectID=?',[item.RetainedObjectID]);purged++;
    }
    return {purged};
  });
  return {publish,purgeArchives,purgeFiles,purgeEvidence,purgeClosedEvidence,purgeCompletedJobs};
};
module.exports={createRetentionMaintenance,held};
