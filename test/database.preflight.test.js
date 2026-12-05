const test=require('node:test');
const assert=require('node:assert/strict');
const {preflight,classifyFailure}=require('../scripts/database-tls-preflight.cjs');

test('preflight permits only fixed read-only probes and closes its connection',async()=>{
  const calls=[];let closed=false;
  const result=await preflight({DB_HOST:'db.example.invalid',DB_USER:'probe',DB_NAME:'disposable'},async options=>{
    assert.equal(options.ssl.rejectUnauthorized,true);
    assert.equal(options.ssl.verifyIdentity,true);
    return {query:async sql=>{
      calls.push(sql);
      if(sql==='SELECT 1 AS ok')return [[{ok:1}]];
      assert.equal(sql,"SHOW SESSION STATUS WHERE Variable_name IN ('Ssl_cipher','Ssl_version')");
      return [[{Variable_name:'Ssl_cipher',Value:'TLS_AES_256_GCM_SHA384'},{Variable_name:'Ssl_version',Value:'TLSv1.3'}]];
    },end:async()=>{closed=true;}};
  });
  assert.equal(result.passed,true);assert.equal(closed,true);assert.equal(calls.length,2);
});

test('preflight rejects missing TLS evidence and closes a failed session',async()=>{
  let closed=false;
  await assert.rejects(()=>preflight({DB_HOST:'db.example.invalid',DB_USER:'probe',DB_NAME:'disposable'},async()=>({
    query:async sql=>sql==='SELECT 1 AS ok'?[[{ok:1}]]:[[]],end:async()=>{closed=true;},
  })),/TLS session verification failed/);
  assert.equal(closed,true);
});

test('preflight classifies certificate failures without returning raw errors or credentials',()=>{
  assert.equal(classifyFailure({code:'HANDSHAKE_SSL_ERROR',message:'self-signed certificate in certificate chain'}),'TRUSTED_CA_REQUIRED');
  assert.equal(classifyFailure({code:'ERR_TLS_CERT_ALTNAME_INVALID',message:'private-host'}),'CERTIFICATE_IDENTITY_MISMATCH');
  assert.equal(classifyFailure({code:'CERT_HAS_EXPIRED'}),'CERTIFICATE_DATE_INVALID');
  assert.equal(classifyFailure({message:'Access denied for private-user with private-password'}),'CONNECTION_OR_CONFIGURATION_FAILED');
});
