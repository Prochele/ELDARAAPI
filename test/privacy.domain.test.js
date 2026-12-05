const test=require('node:test');
const assert=require('node:assert/strict');
const d=require('../src/privacy/domain');
const {validateDecision}=require('../src/privacy/operations');
const {sameDate}=require('../src/billing/planChanges');
test('explicit current consent gets a server timestamp; legacy acceptance is never invented',()=>{
  const before=process.env.PRIVACY_CONTROLS_ENABLED;process.env.PRIVACY_CONTROLS_ENABLED='true';
  try{
    const time=new Date('2026-12-05T00:00:00Z');
    const input={termsVersion:d.POLICY_VERSION,privacyVersion:d.POLICY_VERSION,termsAccepted:true,coreProcessingAccepted:true,acceptedAt:'1900-01-01'};
    const accepted=d.consent(input,time);assert.equal(accepted.acceptedAt,time.toISOString());assert.match(accepted.terms,/^[a-f0-9]{64}$/);
    assert.equal(d.consent(undefined,time,{required:false}),null);
    assert.throws(()=>d.consent(undefined,time,{required:true}),/Read and agree/);
    for(const changed of [{termsAccepted:false},{coreProcessingAccepted:false},{privacyVersion:'old'}])assert.throws(()=>d.consent({...input,...changed}),/explicitly/);
  }finally{if(before===undefined)delete process.env.PRIVACY_CONTROLS_ENABLED;else process.env.PRIVACY_CONTROLS_ENABLED=before;}
});
test('privacy request intake rejects identity injection, unsupported purposes and credential-sized payloads',()=>{
  const valid={type:'DELETION',details:'Delete my account data please',clientKey:'request-key-123'};
  assert.equal(d.request(valid).type,'DELETION');
  for(const extra of [{userId:2},{patronId:2},{state:'COMPLETED'}])assert.throws(()=>d.request({...valid,...extra}),/Only/);
  assert.throws(()=>d.request({...valid,type:'PAYMENT_REFUND'}),/supported/);
  assert.throws(()=>d.request({...valid,details:'x'.repeat(2001)}),/2000/);
});
test('approval and completed deletion require verification, reviewed scope and evidence',()=>{
  const item={Version:2,State:'IN_REVIEW',RequestType:'DELETION'};
  assert.throws(()=>validateDecision(item,{version:2,state:'APPROVED',actor:'support-team',response:'Approved for review'}),/verification/);
  const decision={version:2,state:'APPROVED',actor:'support-team',response:'Your request scope has been reviewed.',identityVerified:true,evidenceReference:'case-proof-1',decision:{scope:'Account personal data; shared records reviewed'}};
  assert.equal(validateDecision(item,decision).state,'APPROVED');
  assert.throws(()=>validateDecision({...item,State:'APPROVED'},{...decision,state:'COMPLETED'}),/fulfilment/);
  assert.throws(()=>validateDecision({...item,State:'CANCELLED'},decision),/transition/);
});
test('adult eligibility respects the Indian birthday and rejects impossible dates',()=>{
  const now=new Date('2026-12-04T20:00:00Z');
  assert.doesNotThrow(()=>d.assertAdultDOB('2008-12-05',now));
  assert.throws(()=>d.assertAdultDOB('2008-12-06',now),/18/);
  assert.throws(()=>d.assertAdultDOB('2000-02-31',now),/valid/);
  assert.equal(sameDate('2026-12-05T00:00:00Z',new Date('2026-12-05T00:00:00Z')),true);
});
