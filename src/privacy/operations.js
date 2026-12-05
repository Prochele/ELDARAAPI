// Operator-only workflow; intentionally not exposed as an app/admin HTTP route.
// A status transition does not execute erasure or export another person's data.
const {randomUUID}=require('node:crypto');
const d=require('./domain');
const {createPrivacyRepository}=require('./repository');
const transitions={
  SUBMITTED:['IN_REVIEW','AWAITING_IDENTITY','NEEDS_INFORMATION','REJECTED'],
  AWAITING_IDENTITY:['IN_REVIEW','NEEDS_INFORMATION','REJECTED'],
  NEEDS_INFORMATION:['IN_REVIEW','AWAITING_IDENTITY','REJECTED'],
  IN_REVIEW:['AWAITING_IDENTITY','NEEDS_INFORMATION','APPROVED','REJECTED'],
  APPROVED:['COMPLETED','IN_REVIEW'],
};
const validateDecision=(item,input)=>{
  if(typeof input.actor!=='string'||input.actor.trim().length<3||input.actor.length>100) d.fail('Identify the authorised operator.');
  if(!Number.isInteger(input.version)||input.version!==item.Version) d.fail('Request version changed. Review the current record.',409);
  if(!transitions[item.State]?.includes(input.state)) d.fail('This transition is not permitted.',409);
  const response=typeof input.response==='string'?input.response.trim():'';
  if(response.length<5||response.length>2000) d.fail('Provide a clear user-facing response in 5 to 2000 characters.');
  if(['APPROVED','COMPLETED'].includes(input.state)){
    if(input.identityVerified!==true||typeof input.evidenceReference!=='string'||input.evidenceReference.trim().length<5||input.evidenceReference.length>200)
      d.fail('Approval/fulfilment needs identity or authority verification and an evidence reference.');
    if(!input.decision||typeof input.decision.scope!=='string'||input.decision.scope.trim().length<5) d.fail('Record the reviewed processing scope.');
  }
  if(input.state==='COMPLETED'){
    if(typeof input.decision.fulfilmentReference!=='string'||input.decision.fulfilmentReference.trim().length<5)
      d.fail('Record independent evidence of actual fulfilment before completing a request.');
    if(item.RequestType==='DELETION'&&(!Array.isArray(input.decision.retainedCategories)||typeof input.decision.retentionExplanation!=='string'))
      d.fail('Explain what was erased and each retained category and reason.');
    if(item.RequestType==='WITHDRAWAL'&&typeof input.decision.processingStopped!=='string')
      d.fail('Identify the processing actually stopped and any lawful retention.');
  }
  if(input.decision&&JSON.stringify(input.decision).length>4000) d.fail('Use short decision metadata, not copies of personal records.');
  return {...input,response};
};
const createPrivacyOperations=pool=>{
  const r=createPrivacyRepository(pool);
  const queue=()=>r.rows(`SELECT RequestID id,RequestType type,State state,Version version,CreatedAt createdAt
    FROM PrivacyRequest WHERE State NOT IN ('COMPLETED','CANCELLED','REJECTED') ORDER BY CreatedAt LIMIT 100`);
  const inspect=async id=>{
    const [request]=await r.rows('SELECT * FROM PrivacyRequest WHERE RequestID=?',[id]);
    if(!request)d.fail('Request not found.',404);
    const events=await r.rows('SELECT * FROM PrivacyRequestEvent WHERE RequestID=? ORDER BY Version',[id]);
    return {request,events};
  };
  const transition=(id,input)=>r.transaction(async c=>{
    const [item]=await r.rows('SELECT * FROM PrivacyRequest WHERE RequestID=? FOR UPDATE',[id],c);
    if(!item)d.fail('Request not found.',404);
    const decision=validateDecision(item,input),version=item.Version+1;
    await r.rows('UPDATE PrivacyRequest SET State=?,Version=?,UserResponse=?,UpdatedAt=UTC_TIMESTAMP(3) WHERE RequestID=?',
      [decision.state,version,decision.response,id],c);
    await r.rows(`INSERT INTO PrivacyRequestEvent(EventID,RequestID,Version,State,Actor,IdentityVerified,EvidenceReference,DecisionJSON,UserResponse,CreatedAt)
      VALUES(?,?,?,?,?,?,?,?,?,UTC_TIMESTAMP(3))`,[randomUUID(),id,version,decision.state,decision.actor,
      decision.identityVerified===true?1:0,decision.evidenceReference||null,decision.decision?JSON.stringify(decision.decision):null,decision.response],c);
    return {id,state:decision.state,version,notice:'This records the review decision; it does not execute data export, deletion or payment changes.'};
  });
  return {queue,inspect,transition};
};
module.exports={createPrivacyOperations,validateDecision,transitions};
