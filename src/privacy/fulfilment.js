// Restricted operator operations. No HTTP route or scheduled erasure worker.
// Every scope is for the verified request's own subject, never supplied UserID.
const {randomUUID,createHash}=require('node:crypto');
const d=require('./domain');
const {enforceRetentionFloor}=require('./retentionPolicy');
const {evidence,context,sqlDate}=require('./restrictedRetention');
const {cryptoFromEnvironment}=require('./retentionCrypto');
const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const scopes={
  ERASE_PERSONAL_BMI:{type:'DELETION',erase:true,steps:[['BMIMeasurement','UserID=?']]},
  ERASE_PERSONAL_FACIAL_SCANS:{type:'DELETION',erase:true,steps:[['FacialScanResult','UserID=?']]},
  ERASE_PERSONAL_WALKING:{type:'DELETION',erase:true,steps:[
    ['WalkingDailySnapshot','UserID=?'],['WalkingLog','UserID=?'],['WalkingGoal','UserID=?'],
  ]},
  ERASE_PERSONAL_WELLNESS:{type:'DELETION',erase:true,steps:[
    ['WellnessCheckInEdit','CheckInID IN (SELECT ID FROM WellnessCheckIn WHERE PatronID=?)'],
    ['WellnessCheckIn','PatronID=?'],['WellnessAssistance','PatronID=?'],
  ]},
  ERASE_SELF_HEALTH_RECORDS:{type:'DELETION',erase:true,steps:[
    ['MedicineIntakeLog','ScheduleId IN (SELECT ScheduleId FROM MedicineSchedule WHERE PatronId=?)'],
    ['MedicineScheduleLog','ScheduleId IN (SELECT ScheduleId FROM MedicineSchedule WHERE PatronId=?)'],
    ['MedicineOCRData','MedicineId IN (SELECT MedicineId FROM MedicineMaster WHERE PatronId=?)'],
    ['MedicineSchedule','PatronId=?'],['MedicineMaster','PatronId=?'],
    ['Vitals','PatronId=?'],['DoctorAppointment','PatronId=?'],['DailyActivity','UserId=?'],
  ]},
  REVOKE_ACCOUNT_ACCESS:{type:['DELETION','WITHDRAWAL'],steps:[
    ['ScheduleReminderDevices','UserID=?'],['UserTokens','UserID=?'],['UserDeviceInfo','UserID=?'],
    ['CareNotice','RecipientID=?'],
  ]},
  WITHDRAW_OPTIONAL_ANALYTICS:{type:'WITHDRAWAL',steps:[]},
  REDACT_ACCOUNT_IDENTITY:{type:'DELETION',erase:true,steps:[]},
  ERASE_OWNED_FILES:{type:'DELETION',erase:true,steps:[['filestorage',"entity_type='pta' AND entity_id=?"]]},
  ERASE_RESTRICTED_COPIES:{type:'DELETION',erase:true,steps:[['RetentionArchive','SubjectID=?']]},
};
const requireScope=scope=>{if(!Object.hasOwn(scopes,scope))d.fail('Choose a supported fulfilment scope.');return scopes[scope];};
const decode=value=>typeof value==='string'?JSON.parse(value):value;
const createPrivacyFulfilment=(pool,{eraseOwnedObjects}={})=>{
  const q=async(c,sql,args=[])=>(await c.query(sql,args))[0];
  const readRequest=async(c,id,lock=false)=>{
    const [item]=await q(c,`SELECT * FROM PrivacyRequest WHERE RequestID=?${lock?' FOR UPDATE':''}`,[id]);
    if(!item)d.fail('Request not found.',404);
    return item;
  };
  const inventory=async(c,item,scope,lock=false)=>{
    const spec=requireScope(scope);
    const tables=new Set((await q(c,'SELECT TABLE_NAME name FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE()')).map(t=>t.name));
    const counts=[],fingerprints=[],missing=[];
    const [subject]=await q(c,`SELECT UserID,StatusID FROM UserMaster WHERE UserID=?${lock?' FOR UPDATE':''}`,[item.UserID]);
    if(!subject)d.fail('Request subject not found. Review earlier fulfilment evidence.',409);
    if(scope==='REDACT_ACCOUNT_IDENTITY'){
      const [identity]=await q(c,'SELECT * FROM UserMaster WHERE UserID=?',[item.UserID]);
      fingerprints.push({table:'UserMaster',hash:hash(identity)});
    }
    for(const [table,where]of spec.steps){
      if(!tables.has(table)){missing.push(table);continue;}
      // SQL identifiers/conditions are exclusively from the registry above.
      // Fingerprints stay in memory; no health data is returned in the preview.
      const rows=await q(c,`SELECT * FROM \`${table}\` WHERE ${where} LIMIT 10001${lock?' FOR UPDATE':''}`,[item.UserID]);
      if(rows.length>10000)d.fail('This case requires a reviewed batch procedure; no data was changed.',409);
      counts.push({table,rows:rows.length});fingerprints.push({table,hash:hash(rows.map(row=>JSON.stringify(row)).sort())});
    }
    let fileReferences=0;
    if(scope==='ERASE_SELF_HEALTH_RECORDS'&&tables.has('MedicineMaster')){
      const [files]=await q(c,'SELECT COUNT(DISTINCT FileId) total FROM MedicineMaster WHERE PatronId=? AND FileId IS NOT NULL',[item.UserID]);
      fileReferences=Number(files.total);
    }
    let sharedFileReferences=0;
    if(scope==='ERASE_OWNED_FILES'&&tables.has('filestorage')){
      const [shared]=await q(c,`SELECT COUNT(*) total FROM filestorage F WHERE F.entity_type='pta' AND F.entity_id=? AND
        (EXISTS(SELECT 1 FROM filestorage O WHERE O.s3_key=F.s3_key AND (O.entity_type<>'pta' OR O.entity_id<>F.entity_id))
        ${tables.has('MedicineMaster')?'OR EXISTS(SELECT 1 FROM MedicineMaster M WHERE M.FileId=F.file_id AND M.PatronId<>F.entity_id)':''})`,[item.UserID]);
      sharedFileReferences=Number(shared.total);
    }
    const result={requestId:item.RequestID,requestVersion:item.Version,scope,counts,missingTables:missing,fileReferences,
      sharedFileReferences,subjectActive:Number(subject.StatusID)===1};
    return {...result,planHash:hash({result,fingerprints}),notice:'Preview only. No records changed. This scope does not cover all account data, shared records, devices, backups or provider copies.'};
  };
  const preview=(id,scope)=>transaction(async c=>{
    const item=await readRequest(c,id);return inventory(c,item,scope);
  },true);
  const transaction=async(work,readOnly=false)=>{
    const c=await pool.getConnection();
    try{
      if(readOnly)await c.query('SET TRANSACTION READ ONLY');
      await c.beginTransaction();const result=await work(c);await c.commit();return result;
    }catch(error){await c.rollback();throw error;}finally{c.release();}
  };
  const execute=(id,input)=>transaction(async c=>{
    const restricted=process.env.RESTRICTED_RETENTION_ENABLED==='true';
    if(restricted)await q(c,'SELECT ID FROM RetentionMutex WHERE ID=1 FOR UPDATE');
    if(input.executionApproved!==true)d.fail('Explicit execution authorisation is required.',403);
    if(typeof input.actor!=='string'||input.actor.trim().length<3||input.actor.length>100)d.fail('Identify the authorised operator.');
    d.clientKey(input.clientKey);
    const spec=requireScope(input.scope),item=await readRequest(c,id,true);
    const [prior]=await q(c,'SELECT * FROM PrivacyFulfilment WHERE RequestID=? AND ClientKey=?',[id,input.clientKey]);
    if(prior){
      if(prior.Scope!==input.scope||prior.PlanHash!==input.planHash)d.fail('That fulfilment reference was used for a different plan.',409);
      return {...decode(prior.ResultJSON),executionId:prior.ExecutionID,existing:true};
    }
    if(item.State!=='APPROVED'||item.Version!==input.version)d.fail('Review and approve the current request before execution.',409);
    if(![spec.type].flat().includes(item.RequestType))d.fail('This scope does not match the approved request type.',409);
    const [event]=await q(c,'SELECT * FROM PrivacyRequestEvent WHERE RequestID=? AND Version=?',[id,item.Version]);
    const decision=event?.DecisionJSON?decode(event.DecisionJSON):null;
    if(!Number(event?.IdentityVerified)||!decision?.approvedActions?.includes(input.scope))d.fail('Verified identity/authority and explicit approval of this scope are required.',403);
    if(spec.erase){
      const review=decision.retentionReview;
      if(review?.reviewed!==true||typeof review.evidenceReference!=='string'||review.evidenceReference.trim().length<5||
        !Number.isFinite(Date.parse(review.eraseNotBefore))||Date.parse(review.eraseNotBefore)>Date.now())
        d.fail('A recorded retention review and an elapsed permitted-erasure date are required.',409);
      enforceRetentionFloor(review);
      if(restricted){
        if(await require('./retentionMaintenance').held(c,item.UserID,'CARE',Date.now()))
          d.fail('A recorded restricted-retention hold blocks this erasure.',409);
        const [copies]=await q(c,'SELECT COUNT(*) n FROM RetentionArchive WHERE SubjectID=? AND RetainUntil>UTC_TIMESTAMP(3)',[item.UserID]);
        const [objects]=await q(c,'SELECT COUNT(*) n FROM RetainedObject WHERE SubjectID=? AND PurgedAt IS NULL AND RetainUntil>UTC_TIMESTAMP(3)',[item.UserID]);
        if(Number(copies.n)||Number(objects.n))d.fail('Restricted copies have not completed their recorded minimum retention.',409);
      }
    }
    const plan=await inventory(c,item,input.scope,true);
    if(plan.planHash!==input.planHash)d.fail('Records changed after preview. Review a fresh preview before execution.',409);
    if(plan.missingTables.length)d.fail('The selected scope is not fully installed. Review database/schema coverage.',409);
    if(spec.erase&&plan.subjectActive)d.fail('Revoke this account access first, then review a fresh preview after in-flight processing has been stopped.',409);
    if(spec.erase&&(typeof input.processingStoppedEvidence!=='string'||input.processingStoppedEvidence.trim().length<5))
      d.fail('Record evidence that in-flight processing and relevant sync have been stopped before erasure.',409);
    if(plan.fileReferences)d.fail('Medicine files need a separately verified object-storage erasure plan before health-row deletion.',409);
    if(plan.sharedFileReferences)d.fail('Shared object references require a separately reviewed decision. No objects were erased.',409);
    const counts=[];
    if(input.scope==='ERASE_OWNED_FILES'){
      if(typeof eraseOwnedObjects!=='function')d.fail('Configure the explicitly approved object-storage eraser for this case.',409);
      if(!eraseOwnedObjects.storeFingerprint||decision.objectStoreFingerprint!==eraseOwnedObjects.storeFingerprint)
        d.fail('The configured object store does not match the independently reviewed store fingerprint.',409);
      const files=await q(c,"SELECT file_id,s3_key FROM filestorage WHERE entity_type='pta' AND entity_id=?",[item.UserID]);
      let result;
      try{result=await eraseOwnedObjects({userId:item.UserID,files});}
      catch(error){d.fail('File erasure was not fully confirmed. Some objects may already be removed; database changes were rolled back. Reconcile or retry the reviewed case.',409);}
      if(result?.verified!==true)d.fail('Object erasure has no verified result. Do not complete the request.',409);
      const [medicine]=await q(c,"SELECT COUNT(*) total FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='MedicineMaster'");
      if(Number(medicine.total))await q(c,"UPDATE MedicineMaster SET FileId=NULL WHERE PatronId=? AND FileId IN (SELECT file_id FROM filestorage WHERE entity_type='pta' AND entity_id=?)",[item.UserID,item.UserID]);
      counts.push({table:'object-storage',objects:result.objects,removedVersions:result.removedVersions||0,verified:true});
    }
    // Expiry never calls this. Only a separately approved privacy case can revoke login.
    if(input.scope==='REVOKE_ACCOUNT_ACCESS'){
      const [status]=await q(c,"SELECT StatusID FROM UserStatusMaster WHERE StatusCode IN ('DELT','INAC') AND StatusID<>1 ORDER BY CASE WHEN StatusCode='DELT' THEN 0 ELSE 1 END LIMIT 1");
      if(!status)d.fail('A configured inactive/deleted account status is required.',409);
      await q(c,'UPDATE UserMaster SET StatusID=? WHERE UserID=?',[status.StatusID,item.UserID]);
    }
    if(input.scope==='WITHDRAW_OPTIONAL_ANALYTICS'){
      await q(c,'INSERT INTO PrivacyPreference(UserID,AnalyticsEnabled,UpdatedAt) VALUES(?,0,UTC_TIMESTAMP(3)) ON DUPLICATE KEY UPDATE AnalyticsEnabled=0,Version=Version+1,UpdatedAt=UTC_TIMESTAMP(3)',[item.UserID]);
      await q(c,'INSERT INTO PrivacyPreferenceEvent(EventID,UserID,ClientKey,AnalyticsEnabled,PolicyVersion,UpdatedAt) VALUES(?,?,?,0,?,UTC_TIMESTAMP(3))',[randomUUID(),item.UserID,`case:${hash([id,input.clientKey])}`,d.POLICY_VERSION]);
      counts.push({table:'PrivacyPreference',updated:1});
    }
    if(input.scope==='REDACT_ACCOUNT_IDENTITY'){
      const [column]=await q(c,"SELECT IS_NULLABLE nullableAddress FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='UserMaster' AND COLUMN_NAME='GeoMappingID'");
      if(column?.nullableAddress!=='YES')d.fail('Install and verify the nullable-address migration before identity redaction.',409);
      await q(c,"UPDATE UserMaster SET FirstName='Deleted',LastName='account',MobileNumber=NULL,EmailID=NULL,DOB=NULL,GenderID=NULL,GeoMappingID=NULL WHERE UserID=?",[item.UserID]);
      const [check]=await q(c,'SELECT MobileNumber,EmailID,DOB,GenderID,GeoMappingID,StatusID FROM UserMaster WHERE UserID=?',[item.UserID]);
      if(!check||Number(check.StatusID)===1||['MobileNumber','EmailID','DOB','GenderID','GeoMappingID'].some(key=>check[key]!=null))
        d.fail('Identity redaction verification failed. Changes were rolled back.',409);
      counts.push({table:'UserMaster',redacted:1});
      if(restricted&&decision.processingPurposeEnded===true)await q(c,`INSERT INTO PrivacyProcessingEnd(SubjectID,PurposeEndedAt,EvidenceReference)
        VALUES(?,UTC_TIMESTAMP(3),?) ON DUPLICATE KEY UPDATE PurposeEndedAt=UTC_TIMESTAMP(3),EvidenceReference=VALUES(EvidenceReference),ReopenedAt=NULL`,
        [item.UserID,input.processingStoppedEvidence]);
    }
    for(const [table,where]of spec.steps){
      const result=await q(c,`DELETE FROM \`${table}\` WHERE ${where}`,[item.UserID]);
      counts.push({table,deleted:result.affectedRows});
    }
    const verification=await inventory(c,item,input.scope,true);
    if(verification.counts.some(row=>row.rows!==0))d.fail('Post-execution verification failed. Database changes were rolled back.',409);
    const executionId=randomUUID();
    if(restricted)await evidence(c,{crypto:cryptoFromEnvironment(process.env,'SECURITY_KEYRING_JSON'),now:Date.now()},'SCOPE_ERASE',item.UserID,{scope:input.scope,subjectId:Number(item.UserID)});
    const result={scope:input.scope,counts,verifiedDatabaseScope:true,requestCompleted:false,
      executedAt:new Date().toISOString(),remaining:'Device-local/OS data, shared records, files, backups, provider copies and any unselected categories still require reviewed fulfilment. This does not certify whole-account erasure.'};
    await q(c,'INSERT INTO PrivacyFulfilment(ExecutionID,RequestID,UserID,Scope,ClientKey,PlanHash,Actor,ResultJSON,ExecutedAt) VALUES(?,?,?,?,?,?,?,?,UTC_TIMESTAMP(3))',
      [executionId,id,item.UserID,input.scope,input.clientKey,input.planHash,input.actor,JSON.stringify(result)]);
    return {...result,executionId,existing:false};
  });
  return {preview,execute};
};
module.exports={createPrivacyFulfilment,scopes};
