const test=require('node:test'),assert=require('node:assert/strict'),{randomBytes}=require('node:crypto');
const {startPrivacyRuntime}=require('../src/privacy/runtime');
const ring=key=>JSON.stringify({current:'v1',keys:{v1:key||randomBytes(32).toString('base64')}});
const config=()=>({RESTRICTED_RETENTION_ENABLED:'true',RETENTION_KEYRING_JSON:ring(),SECURITY_KEYRING_JSON:ring(),
  PRIVACY_EVIDENCE_BUCKET:'synthetic-dedicated-evidence',AWS_BUCKET:'synthetic-care',PRIVACY_EVIDENCE_REGION:'ap-south-1'});
const pool=({coverage=false,clockSkew=0,missing=false}={})=>({query:async sql=>{
  if(sql.includes('FROM RetentionCoverage')){if(missing)throw Object.assign(Error('missing'),{code:'ER_NO_SUCH_TABLE'});return [coverage?[{ID:1}]:[]];}
  if(sql.includes('TIMESTAMPDIFF'))return [[{seconds:(Date.now()+clockSkew)/1000}]];
  return [[]];
}});
test('legacy startup works before migration, but existing journal coverage cannot be silently disabled',async()=>{
  await startPrivacyRuntime(pool({missing:true}),null,{source:{}});
  await assert.rejects(startPrivacyRuntime(pool({coverage:true}),null,{source:{}}),/Do not disable/);
});
test('API startup requires disjoint key material, a separate Indian evidence bucket and aligned clocks',async()=>{
  const same=ring();
  for(const change of [{RETENTION_KEYRING_JSON:same,SECURITY_KEYRING_JSON:same},{PRIVACY_EVIDENCE_BUCKET:'synthetic-care'},
    {PRIVACY_EVIDENCE_REGION:'us-east-1'},{RETENTION_KEYRING_JSON:'invalid'}])
    await assert.rejects(startPrivacyRuntime(pool(),{record:()=>{}},{source:{...config(),...change}}));
  await assert.rejects(startPrivacyRuntime(pool({clockSkew:60000}),{record:()=>{}},{source:config()}),/UTC clocks/);
  let drained=false;
  const runtime=await startPrivacyRuntime(pool(),{record:()=>{},drain:async()=>{drained=true;}},{source:config()});
  await runtime.stop();assert.equal(drained,true);
});
