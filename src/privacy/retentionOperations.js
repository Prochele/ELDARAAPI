const {randomUUID}=require('node:crypto');
const {sqlDate,inTransaction,evidence}=require('./restrictedRetention');
const q=async(db,sql,args=[])=>(await db.query({sql,dateStrings:true},args))[0];
const text=(s,min,max)=>typeof s==='string'&&s.trim().length>=min&&s.length<=max;
const operateRetention=async(pool,plan,{evidenceCrypto,clock=()=>Date.now()}={})=>{
  const [target]=await q(pool,'SELECT DATABASE() name');
  if(!plan||plan.expectedDatabase!==target.name)throw Error('Retention target does not match the reviewed database.');
  if(plan.action==='status'){
    const result={};
    for(const table of ['RetentionArchive','RetainedObject','PrivacyEvidenceOutbox','RetentionHold']){
      const [row]=await q(pool,`SELECT COUNT(*) n FROM ${table}`);result[table]=Number(row.n);
    }
    const [pending]=await q(pool,'SELECT COUNT(*) n,MIN(EventAt) oldest FROM PrivacyEvidenceOutbox WHERE PublishedAt IS NULL');
    return {...result,pendingEvidence:Number(pending.n),oldestPendingAt:pending.oldest};
  }
  if(!text(plan.actor,3,100)||!text(plan.evidenceReference,5,200))throw Error('Record the authorised operator and evidence reference.');
  return inTransaction(pool,async db=>{
    await q(db,'SELECT ID FROM RetentionMutex WHERE ID=1 FOR UPDATE');
    const now=clock();
    if(plan.action==='revoke-access'){
      if(!Number.isSafeInteger(plan.subjectId)||plan.subjectId<=0)throw Error('Specify the verified incident subject.');
      const [subject]=await q(db,'SELECT UserID FROM UserMaster WHERE UserID=? FOR UPDATE',[plan.subjectId]);
      if(!subject)throw Error('Incident subject not found.');
      await q(db,'UPDATE UserTokens SET IsActive=0 WHERE UserID=?',[plan.subjectId]);
      await q(db,'UPDATE UserDeviceInfo SET PushToken=NULL WHERE UserID=?',[plan.subjectId]);
      await q(db,'DELETE FROM ScheduleReminderDevices WHERE UserID=?',[plan.subjectId]);
      await evidence(db,{evidenceCrypto,now},'ACCOUNT_REVOKE',plan.subjectId,{subjectId:plan.subjectId,actor:plan.actor,evidenceReference:plan.evidenceReference});
      return {subjectId:plan.subjectId,accessRevoked:true,accountDeactivated:false};
    }
    if(plan.action==='hold'){
      if(!['CARE','SECURITY','EVIDENCE','ALL'].includes(plan.category)||!text(plan.reason,5,500)||
        !(plan.subjectId===null||Number.isSafeInteger(plan.subjectId)&&plan.subjectId>0)||
        !(plan.holdUntil===null||Number.isFinite(Date.parse(plan.holdUntil))&&Date.parse(plan.holdUntil)>now)||
        plan.subjectId===null&&plan.globalHoldApproved!==true)throw Error('Specify an explicit subject/global scope, category, reason and hold end.');
      if(plan.subjectId!==null){const [subject]=await q(db,'SELECT UserID FROM UserMaster WHERE UserID=?',[plan.subjectId]);if(!subject)throw Error('Hold subject not found.');}
      const id=plan.holdId||randomUUID();if(!/^[a-f0-9-]{36}$/.test(id))throw Error('Invalid hold reference.');
      const [prior]=await q(db,'SELECT * FROM RetentionHold WHERE HoldID=?',[id]);
      if(prior){if(prior.EvidenceReference!==plan.evidenceReference||String(prior.SubjectID)!==String(plan.subjectId)||prior.Category!==plan.category||
        prior.Reason!==plan.reason||prior.Actor!==plan.actor||
        (prior.HoldUntil===null)!==(plan.holdUntil===null)||prior.HoldUntil!==null&&Date.parse(prior.HoldUntil+'Z')!==Date.parse(plan.holdUntil)||prior.ReleasedAt)
        throw Error('That hold reference describes a different decision.');return {holdId:id,existing:true};}
      await q(db,'INSERT INTO RetentionHold(HoldID,SubjectID,Category,Reason,EvidenceReference,Actor,CreatedAt,HoldUntil) VALUES(?,?,?,?,?,?,?,?)',
        [id,plan.subjectId,plan.category,plan.reason,plan.evidenceReference,plan.actor,sqlDate(now),plan.holdUntil===null?null:sqlDate(plan.holdUntil)]);
      await evidence(db,{crypto:evidenceCrypto,now},'SECURITY',plan.subjectId,{type:'HOLD_CREATED',holdId:id,actor:plan.actor});
      return {holdId:id,created:true};
    }
    if(plan.action==='release-hold'){
      const [hold]=await q(db,'SELECT * FROM RetentionHold WHERE HoldID=? FOR UPDATE',[plan.holdId]);if(!hold)throw Error('Hold not found.');
      if(hold.ReleasedAt)return {holdId:plan.holdId,existing:true};
      await q(db,'UPDATE RetentionHold SET ReleasedAt=?,ReleaseEvidenceReference=? WHERE HoldID=?',[sqlDate(now),plan.evidenceReference,plan.holdId]);
      await evidence(db,{crypto:evidenceCrypto,now},'SECURITY',hold.SubjectID,{type:'HOLD_RELEASED',holdId:plan.holdId,actor:plan.actor,evidenceReference:plan.evidenceReference});
      return {holdId:plan.holdId,released:true};
    }
    throw Error('Choose status, hold, release-hold or revoke-access.');
  });
};
module.exports={operateRetention};
