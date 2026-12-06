const test=require('node:test');
const assert=require('node:assert/strict');
const d=require('../src/privacy/domain');
test('new registration consent is validated without enabling deferred privacy request controls',()=>{
 const old=process.env.PRIVACY_CONTROLS_ENABLED;delete process.env.PRIVACY_CONTROLS_ENABLED;
 try {
 const consent={termsVersion:d.POLICY_VERSION,privacyVersion:d.POLICY_VERSION,termsAccepted:true,coreProcessingAccepted:true};
 assert.ok(d.consent(consent).terms);
 assert.throws(()=>d.consent({...consent,coreProcessingAccepted:false}),e=>e.status===400);
 assert.throws(()=>d.consent({...consent,termsVersion:'old'}),e=>e.status===400);
 assert.equal(d.consent(null,new Date(),{required:false}),null);
 assert.throws(()=>d.consent(null,new Date(),{required:true}),e=>e.status===400);
 }finally{if(old!==undefined)process.env.PRIVACY_CONTROLS_ENABLED=old;}
});
