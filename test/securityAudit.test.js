const test=require('node:test'),assert=require('node:assert/strict'),{EventEmitter}=require('node:events'),{randomBytes}=require('node:crypto');
const {createSecurityAudit}=require('../src/privacy/securityAudit');
const {createRetentionCrypto}=require('../src/privacy/retentionCrypto');
test('unavailable durable request receipts refuse new API work and expose no database diagnostics',async()=>{
  const crypto=createRetentionCrypto({current:'test',keys:{test:randomBytes(32).toString('base64')}});
  const audit=createSecurityAudit({getConnection:async()=>{throw Error('synthetic-private-database-error');}},{enabled:true,crypto});
  const res=new EventEmitter();res.status=code=>{res.statusCode=code;return res;};res.json=value=>{res.body=value;return res;};
  let accepted=false,logs=[];const old=console.error;console.error=(...v)=>logs.push(v.join(' '));
  try{await audit.middleware({method:'POST',socket:{remoteAddress:'127.0.0.1'}},res,()=>{accepted=true;});await audit.drain();}
  finally{console.error=old;}
  assert.equal(accepted,false);assert.equal(res.statusCode,503);assert.equal(audit.state().failures,1);
  assert.equal(JSON.stringify([logs,res.body]).includes('synthetic-private-database-error'),false);
});
