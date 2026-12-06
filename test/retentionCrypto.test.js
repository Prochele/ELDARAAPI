const test=require('node:test'),assert=require('node:assert/strict'),{randomBytes}=require('node:crypto');
const {createRetentionCrypto}=require('../src/privacy/retentionCrypto');
test('restricted payloads authenticate their domain/id and reject ciphertext or tag tampering',()=>{
  const crypto=createRetentionCrypto({current:'care',keys:{care:randomBytes(32).toString('base64')}});
  const context={kind:'CARE',id:'one'},envelope=crypto.seal({note:'synthetic-private-health'},context);
  assert.equal(JSON.stringify(envelope).includes('synthetic-private-health'),false);
  assert.deepEqual(crypto.open(envelope,context),{note:'synthetic-private-health'});
  assert.throws(()=>crypto.open(envelope,{kind:'SECURITY',id:'one'}));
  assert.throws(()=>crypto.open(envelope,{kind:'CARE',id:'other'}));
  const tag=Buffer.from(envelope.tag,'base64');tag[0]^=1;
  assert.throws(()=>crypto.open({...envelope,tag:tag.toString('base64')},context));
});
test('rotation retains old-key decryptability and new writes use only the current key',()=>{
  const old=randomBytes(32).toString('base64'),fresh=randomBytes(32).toString('base64');
  const envelope=createRetentionCrypto({current:'old',keys:{old}}).seal({value:1},{id:1});
  const rotated=createRetentionCrypto({current:'new',keys:{old,new:fresh}});
  assert.equal(rotated.open(envelope,{id:1}).value,1);
  assert.equal(rotated.seal({value:2},{id:2}).keyId,'new');
  assert.throws(()=>createRetentionCrypto({current:'new',keys:{new:fresh}}).open(envelope,{id:1}));
  assert.throws(()=>createRetentionCrypto({current:'bad',keys:{bad:'not-a-32-byte-key'}}));
});
