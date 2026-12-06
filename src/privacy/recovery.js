const {randomUUID,createHash}=require('node:crypto');
const {context,sqlDate,inTransaction,specs,patchSpecs}=require('./restrictedRetention');
const {calendarYearAfter}=require('./retentionPolicy');
const q=async(db,sql,args=[])=>(await db.query({sql,dateStrings:true},args))[0];
const stamp=value=>Date.parse(/Z$|[+-]\d\d:\d\d$/.test(value)?value:value+'Z');
const reference=value=>typeof value==='string'&&value.trim().length>=5&&value.length<=200;
const {versions}=require('./retainedVersion');
const registry={...specs,...patchSpecs,...versions};
for(const parent of Object.values(specs))for(const child of parent.children||[])registry[child.table]=child;
const keySpec=(table,keys)=>{
  const spec=registry[table];
  if(!spec||!keys||JSON.stringify(Object.keys(keys).sort())!==JSON.stringify([...spec.keys].sort()))throw Error('Unrecognised recovery row identity.');
  for(const value of Object.values(keys))if(!(Number.isSafeInteger(value)&&value>0)&&!(typeof value==='string'&&/^(?:\d+|\d{4}-\d{2}-\d{2})$/.test(value)))throw Error('Invalid recovery row key.');
  return spec;
};
const verifyOwner=async(db,table,keys,spec,subject)=>{
  const [row]=await q(db,`SELECT Root.*${spec.subjectSelect?`,${spec.subjectSelect} recoverySubject`:''} FROM \`${table}\` Root WHERE ${spec.keys.map(k=>`Root.\`${k}\`=?`).join(' AND ')} FOR UPDATE`,spec.keys.map(k=>keys[k]));
  if(row&&(spec.subject||spec.subjectSelect)&&Number(spec.subject?row[spec.subject]:row.recoverySubject)!==Number(subject))
    throw Error('Recovery row belongs to a different subject.');
};
const makeRecoveryBundle=async(pool,{backupAt,cutoffAt,writersStoppedEvidence},{evidenceCrypto,clock=()=>Date.now()}={})=>{
  if(!reference(writersStoppedEvidence)||!Number.isFinite(stamp(backupAt))||!Number.isFinite(stamp(cutoffAt))||
    stamp(backupAt)>stamp(cutoffAt)||stamp(cutoffAt)>clock()||Date.parse(calendarYearAfter(stamp(backupAt)))<clock())
    throw Error('Supply a covered backup, cutoff and independently verified stopped-writer evidence.');
  return inTransaction(pool,async db=>{
    await q(db,'SELECT ID FROM RetentionMutex WHERE ID=1 FOR UPDATE');
    const [coverage]=await q(db,'SELECT StartedAt FROM RetentionCoverage WHERE ID=1');
    if(!coverage||stamp(coverage.StartedAt)>stamp(backupAt))throw Error('Backup predates verified deletion-journal coverage.');
    const [pending]=await q(db,"SELECT COUNT(*) n FROM PrivacyEvidenceOutbox WHERE Kind<>'SECURITY' AND EventAt<=? AND PublishedAt IS NULL",[sqlDate(cutoffAt)]);
    if(Number(pending.n))throw Error('Publish and verify the independent erasure journal before recovery export.');
    const events=await q(db,"SELECT * FROM PrivacyEvidenceOutbox WHERE Kind<>'SECURITY' AND EventAt>=? AND EventAt<=? ORDER BY Sequence LIMIT 5001",[sqlDate(backupAt),sqlDate(cutoffAt)]);
    const holds=await q(db,'SELECT * FROM RetentionHold ORDER BY CreatedAt LIMIT 5001');
    if(events.length>5000||holds.length>5000)throw Error('Use a reviewed windowed export; this bundle would be incomplete.');
    const id=randomUUID();
    return {version:1,id,envelope:evidenceCrypto.seal({version:1,backupAt,cutoffAt,coverageStartedAt:coverage.StartedAt,
      writersStoppedEvidence,events,holds},context('RECOVERY',id))};
  });
};
const replayScope=async(db,data,subject)=>{
  const {scopes}=require('./fulfilment'),spec=scopes[data.scope];
  if(!spec||Number(data.subjectId)!==Number(subject))throw Error('Unrecognised reviewed recovery scope.');
  if(data.scope==='REVOKE_ACCOUNT_ACCESS'){
    const [status]=await q(db,"SELECT StatusID FROM UserStatusMaster WHERE StatusCode IN ('DELT','INAC') AND StatusID<>1 ORDER BY CASE WHEN StatusCode='DELT' THEN 0 ELSE 1 END LIMIT 1");
    if(!status)throw Error('Recovery account status is unconfigured.');
    await q(db,'UPDATE UserMaster SET StatusID=? WHERE UserID=?',[status.StatusID,subject]);
  }
  if(data.scope==='REDACT_ACCOUNT_IDENTITY')await q(db,"UPDATE UserMaster SET FirstName='Deleted',LastName='account',MobileNumber=NULL,EmailID=NULL,DOB=NULL,GenderID=NULL,GeoMappingID=NULL WHERE UserID=?",[subject]);
  if(data.scope==='WITHDRAW_OPTIONAL_ANALYTICS')await q(db,'UPDATE PrivacyPreference SET AnalyticsEnabled=0 WHERE UserID=?',[subject]);
  if(data.scope==='ERASE_OWNED_FILES')await q(db,"UPDATE MedicineMaster SET FileId=NULL WHERE PatronId=? AND FileId IN (SELECT file_id FROM filestorage WHERE entity_type='pta' AND entity_id=?)",[subject,subject]);
  for(const [table,where]of spec.steps)await q(db,`DELETE FROM \`${table}\` WHERE ${where}`,[subject]);
};
const reconcileRecovery=async(pool,bundle,{expectedDatabase,isolatedTarget,writersStoppedEvidence,evidenceReference},
  {crypto,evidenceCrypto,clock=()=>Date.now()}={})=>{
  if(isolatedTarget!==true||!reference(writersStoppedEvidence)||!reference(evidenceReference)||!/^\w+$/.test(expectedDatabase||''))throw Error('An isolated target, stopped writers and review evidence are required.');
  const body=evidenceCrypto.open(bundle.envelope,context('RECOVERY',bundle.id));
  if(body.version!==1||!Array.isArray(body.events)||!Array.isArray(body.holds)||body.events.length>5000||stamp(body.coverageStartedAt)>stamp(body.backupAt))throw Error('Recovery coverage is invalid.');
  const bundleHash=createHash('sha256').update(JSON.stringify(bundle)).digest('hex');
  return inTransaction(pool,async db=>{
    const [database]=await q(db,'SELECT DATABASE() name');if(database.name!==expectedDatabase)throw Error('Recovery target does not match the approved database.');
    await q(db,'SELECT ID FROM RetentionMutex WHERE ID=1 FOR UPDATE');
    const [prior]=await q(db,'SELECT ResultJSON FROM PrivacyRestoreRun WHERE BundleHash=?',[bundleHash]);
    if(prior)return {...(typeof prior.ResultJSON==='string'?JSON.parse(prior.ResultJSON):prior.ResultJSON),existing:true};
    for(const hold of body.holds){
      if(!reference(hold.EvidenceReference)||hold.ReleasedAt&&!reference(hold.ReleaseEvidenceReference))throw Error('Recovery hold evidence is invalid.');
      const [old]=await q(db,'SELECT * FROM RetentionHold WHERE HoldID=? FOR UPDATE',[hold.HoldID]);
      if(old&&['SubjectID','Category','Reason','EvidenceReference','Actor'].some(k=>String(old[k])!==String(hold[k])))throw Error('Recovery hold identity conflicts with the backup.');
      if(old)await q(db,'UPDATE RetentionHold SET HoldUntil=?,ReleasedAt=?,ReleaseEvidenceReference=? WHERE HoldID=?',
        [hold.HoldUntil,hold.ReleasedAt,hold.ReleaseEvidenceReference,hold.HoldID]);
      else await q(db,`INSERT INTO RetentionHold(HoldID,SubjectID,Category,Reason,EvidenceReference,Actor,CreatedAt,HoldUntil,ReleasedAt,ReleaseEvidenceReference)
        VALUES(?,?,?,?,?,?,?,?,?,?)`,[hold.HoldID,hold.SubjectID,hold.Category,hold.Reason,hold.EvidenceReference,hold.Actor,hold.CreatedAt,hold.HoldUntil,hold.ReleasedAt,hold.ReleaseEvidenceReference]);
    }
    for(const event of body.events){
      if(stamp(event.EventAt)<stamp(body.backupAt)||stamp(event.EventAt)>stamp(body.cutoffAt))throw Error('Recovery event is outside the verified window.');
      const value=evidenceCrypto.open(event.PayloadEnvelope,context(event.Kind,event.EventID)),data=value.data;
      if(String(value.subjectId)!==String(event.SubjectID)||stamp(value.eventAt)!==stamp(event.EventAt)||stamp(value.retainUntil)!==stamp(event.RetainUntil))throw Error('Recovery event metadata is inconsistent.');
      if(event.Kind==='DELETE'){
        const spec=keySpec(data.table,data.keys),keys=Object.keys(data.keys),values=Object.values(data.keys);
        const [owner]=await q(db,`SELECT * FROM \`${data.table}\` WHERE ${keys.map(k=>`\`${k}\`=?`).join(' AND ')} FOR UPDATE`,values);
        if(owner&&spec.subject&&Number(owner[spec.subject])!==Number(event.SubjectID))throw Error('Recovery row belongs to a different subject.');
        if(data.retainedCopy){
          const copy=data.retainedCopy,record=crypto.open(copy.envelope,context('CARE',copy.archiveId));
          if(Number(record.subjectId)!==Number(event.SubjectID)||record.table!==data.table||JSON.stringify(record.keys)!==JSON.stringify(data.keys))throw Error('Retained recovery copy identity is invalid.');
          await q(db,'INSERT IGNORE INTO RetentionArchive(ArchiveID,SubjectID,EntityTable,CapturedAt,RetainUntil,PayloadEnvelope) VALUES(?,?,?,?,?,?)',
            [copy.archiveId,event.SubjectID,data.table,record.capturedAt,record.retainUntil,JSON.stringify(copy.envelope)]);
        }
        await q(db,`DELETE FROM \`${data.table}\` WHERE ${keys.map(k=>`\`${k}\`=?`).join(' AND ')}`,values);
      }else if(event.Kind==='ROW_VERSION'){
        const spec=keySpec(data.table,data.keys),copy=data.retainedCopy,record=crypto.open(copy.envelope,context('CARE',copy.archiveId)),
          state=crypto.open(data.currentState,context('POST_STATE',data.stateId));
        if(!versions[data.table]||record.table!==data.table||state.table!==data.table||Number(record.subjectId)!==Number(event.SubjectID)||
          Number(state.subjectId)!==Number(event.SubjectID)||JSON.stringify(state.keys)!==JSON.stringify(data.keys)||JSON.stringify(record.keys)!==JSON.stringify(data.keys))throw Error('Recovery version identity is invalid.');
        const changes=Object.keys(state.changes);if(!changes.length||changes.some(k=>!spec.fields.includes(k)))throw Error('Recovery version field is invalid.');
        await verifyOwner(db,data.table,data.keys,spec,event.SubjectID);
        await q(db,'INSERT IGNORE INTO RetentionArchive(ArchiveID,SubjectID,EntityTable,CapturedAt,RetainUntil,PayloadEnvelope) VALUES(?,?,?,?,?,?)',
          [copy.archiveId,event.SubjectID,data.table,record.capturedAt,record.retainUntil,JSON.stringify(copy.envelope)]);
        await q(db,`UPDATE \`${data.table}\` SET ${changes.map(k=>`\`${k}\`=?`).join(',')} WHERE ${spec.keys.map(k=>`\`${k}\`=?`).join(' AND ')}`,[...Object.values(state.changes),...Object.values(data.keys)]);
      }else if(event.Kind==='ARCHIVE_PURGE')await q(db,'DELETE FROM RetentionArchive WHERE ArchiveID=?',[data.archiveId]);
      else if(event.Kind==='ROW_PATCH'){
        keySpec(data.table,data.keys);const spec=patchSpecs[data.table],fields=Object.keys(data.changes);
        if(!spec||!fields.length||fields.some(k=>!spec.fields.includes(k)))throw Error('Unrecognised recovery field.');
        await verifyOwner(db,data.table,data.keys,spec,event.SubjectID);
        await q(db,`UPDATE \`${data.table}\` SET ${fields.map(k=>`\`${k}\`=?`).join(',')} WHERE ${spec.keys.map(k=>`\`${k}\`=?`).join(' AND ')}`,[...fields.map(k=>data.changes[k]),...Object.values(data.keys)]);
        if(data.table==='UserMaster'&&Number(data.changes.StatusID)!==1)await q(db,'UPDATE UserTokens SET IsActive=0 WHERE UserID=?',[data.keys.UserID]);
        if(data.table==='MedicineMaster'&&Number(data.changes.IsDeleted)===1)await q(db,'UPDATE MedicineSchedule SET IsDeleted=1 WHERE MedicineId=?',[data.keys.MedicineId]);
      }else if(event.Kind==='FILE_DELETE'){
        if(data.purged){await q(db,'UPDATE MedicineMaster SET FileId=NULL WHERE FileId=? AND PatronId=?',[data.fileId,event.SubjectID]);await q(db,'DELETE FROM filestorage WHERE file_id=? AND entity_id=?',[data.fileId,event.SubjectID]);
          await q(db,'DELETE FROM RetainedObject WHERE FileID=? AND SubjectID=?',[data.fileId,event.SubjectID]);}
        else{
          await q(db,'UPDATE filestorage SET is_deleted=1,is_active=0 WHERE file_id=? AND entity_id=?',[data.fileId,event.SubjectID]);
          if(data.retainedJob){const job=data.retainedJob,value=crypto.open(job.envelope,context('FILE',job.id));
            if(Number(value.subjectId)!==Number(event.SubjectID)||Number(value.fileId)!==Number(data.fileId))throw Error('Retained file recovery identity is invalid.');
            await q(db,'INSERT IGNORE INTO RetainedObject(RetainedObjectID,FileID,SubjectID,DeletedAt,RetainUntil,PayloadEnvelope) VALUES(?,?,?,?,?,?)',
              [job.id,data.fileId,event.SubjectID,job.deletedAt,job.retainUntil,JSON.stringify(job.envelope)]);
          }
        }
      }else if(event.Kind==='ACCOUNT_REVOKE'){
        if(Number(data.subjectId)!==Number(event.SubjectID))throw Error('Recovery revocation subject is inconsistent.');
        await q(db,'UPDATE UserTokens SET IsActive=0 WHERE UserID=?',[event.SubjectID]);
        await q(db,'UPDATE UserDeviceInfo SET PushToken=NULL WHERE UserID=?',[event.SubjectID]);
        await q(db,'DELETE FROM ScheduleReminderDevices WHERE UserID=?',[event.SubjectID]);
      }else if(event.Kind==='SCOPE_ERASE')await replayScope(db,data,event.SubjectID);
      else if(event.Kind==='PRIVACY_PURGE'){
        for(const id of data.requestIds){
          await q(db,'DELETE FROM PrivacyFulfilment WHERE RequestID=? AND UserID=?',[id,event.SubjectID]);
          await q(db,'DELETE E FROM PrivacyRequestEvent E JOIN PrivacyRequest R ON R.RequestID=E.RequestID WHERE R.RequestID=? AND R.UserID=?',[id,event.SubjectID]);
          await q(db,'DELETE FROM PrivacyRequest WHERE RequestID=? AND UserID=?',[id,event.SubjectID]);
        }
        for(const table of ['PrivacyConsent','PrivacyPreferenceEvent','PrivacyPreference'])await q(db,`DELETE FROM ${table} WHERE UserID=?`,[event.SubjectID]);
        await q(db,'DELETE FROM CareAuthority WHERE PatronID=?',[event.SubjectID]);
        await q(db,'DELETE FROM PrivacyProcessingEnd WHERE SubjectID=?',[event.SubjectID]);
      }else throw Error('Unrecognised recovery event kind.');
    }
    const result={runId:randomUUID(),applied:body.events.length,verifiedWindow:true,normalServiceResumed:false};
    await q(db,'INSERT INTO PrivacyRestoreRun(RunID,BundleHash,BackupAt,CutoffAt,AppliedAt,EvidenceReference,ResultJSON) VALUES(?,?,?,?,?,?,?)',
      [result.runId,bundleHash,sqlDate(body.backupAt),sqlDate(body.cutoffAt),sqlDate(clock()),evidenceReference,JSON.stringify(result)]);
    return result;
  });
};
module.exports={makeRecoveryBundle,reconcileRecovery};
