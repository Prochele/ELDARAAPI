const test=require('node:test'),assert=require('node:assert/strict'),{randomUUID}=require('node:crypto');
const {createEvidenceStore,digest}=require('../src/privacy/evidenceStore');
const fixture=({region='ap-south-1',publicBlock=true,denyDelete=false}={})=>{
  const objects=new Map(),calls=[];
  const client={send:async command=>{
    const type=command.constructor.name,args=command.input;calls.push(type);
    if(type==='GetBucketLocationCommand')return {LocationConstraint:region};
    if(type==='GetPublicAccessBlockCommand')return {PublicAccessBlockConfiguration:{BlockPublicAcls:publicBlock,IgnorePublicAcls:true,BlockPublicPolicy:true,RestrictPublicBuckets:true}};
    if(type==='GetBucketEncryptionCommand')return {ServerSideEncryptionConfiguration:{Rules:[{ApplyServerSideEncryptionByDefault:{SSEAlgorithm:'AES256'}}]}};
    if(type==='PutObjectCommand'){
      assert.equal(args.IfNoneMatch,'*');if(objects.has(args.Key))throw Object.assign(Error('exists'),{$metadata:{httpStatusCode:412}});
      objects.set(args.Key,Buffer.from(args.Body));return {};
    }
    if(type==='GetObjectCommand')return {Body:{transformToByteArray:async()=>objects.get(args.Key)}};
    if(type==='GetBucketVersioningCommand')return {};
    if(type==='DeleteObjectCommand'){if(denyDelete)throw Error('synthetic access denied');objects.delete(args.Key);return {};}
    if(type==='HeadObjectCommand'){if(objects.has(args.Key))return {};throw Object.assign(Error('missing'),{$metadata:{httpStatusCode:404}});}
    throw Error('Unexpected provider command '+type);
  }};
  return {objects,calls,store:createEvidenceStore({client,bucket:'synthetic-evidence-bucket',region:'ap-south-1'})};
};
test('Indian encrypted private evidence store verifies immutable writes, retry identity and actual absence',async()=>{
  const {store,objects}=fixture(),key=`eldara-security/v1/2026-12-05/${randomUUID()}.json`,body=Buffer.from('synthetic-encrypted-envelope');
  await store.put(key,body,digest(body));await store.put(key,body,digest(body));assert.equal(objects.size,1);
  await assert.rejects(store.put(key,Buffer.from('different'),digest('different')),/does not match/);
  await store.erase(key);assert.equal(objects.size,0);
});
test('region/public-access failures and out-of-prefix keys cannot write or delete evidence',async()=>{
  for(const options of [{region:'us-east-1'},{publicBlock:false}]){
    const {store,calls}=fixture(options);
    await assert.rejects(store.put(`eldara-security/v1/2026-12-05/${randomUUID()}.json`,Buffer.from('x'),digest('x')));
    assert.equal(calls.includes('PutObjectCommand'),false);
  }
  const {store,calls}=fixture();await assert.rejects(store.erase('pta/1/private.jpg'),/prefix/);assert.equal(calls.length,0);
  const denied=fixture({denyDelete:true}),key=`eldara-security/v1/2026-12-05/${randomUUID()}.json`;
  await denied.store.put(key,Buffer.from('x'),digest('x'));await assert.rejects(denied.store.erase(key),/denied/);assert.equal(denied.objects.size,1);
});
test('versioned evidence erasure removes only the exact key, including old versions and markers',async()=>{
  const key=`eldara-security/v1/2026-12-05/${randomUUID()}.json`,neighbour=key+'.keep';
  let remaining=[{Key:key,VersionId:'old'},{Key:key,VersionId:'current'},{Key:neighbour,VersionId:'unrelated'}],marker=true;
  const base=fixture(),client={send:async command=>{
    const type=command.constructor.name,args=command.input;
    if(type==='GetBucketLocationCommand')return {LocationConstraint:'ap-south-1'};
    if(type==='GetPublicAccessBlockCommand')return {PublicAccessBlockConfiguration:{BlockPublicAcls:true,IgnorePublicAcls:true,BlockPublicPolicy:true,RestrictPublicBuckets:true}};
    if(type==='GetBucketEncryptionCommand')return {ServerSideEncryptionConfiguration:{Rules:[{ApplyServerSideEncryptionByDefault:{SSEAlgorithm:'AES256'}}]}};
    if(type==='GetBucketVersioningCommand')return {Status:'Enabled'};
    if(type==='ListObjectVersionsCommand')return {Versions:remaining,DeleteMarkers:marker?[{Key:key,VersionId:'marker'}]:[]};
    if(type==='DeleteObjectsCommand'){
      assert.ok(args.Delete.Objects.every(v=>v.Key===key));
      for(const item of args.Delete.Objects){remaining=remaining.filter(v=>v.VersionId!==item.VersionId);if(item.VersionId==='marker')marker=false;}
      return {};
    }
    if(type==='HeadObjectCommand')throw Object.assign(Error('missing'),{$metadata:{httpStatusCode:404}});
    throw Error(type);
  }};
  const store=createEvidenceStore({client,bucket:'synthetic-evidence',region:'ap-south-1'});
  await store.erase(key);assert.deepEqual(remaining,[{Key:neighbour,VersionId:'unrelated'}]);assert.equal(marker,false);
});
test('protected evidence writes set and verify the exact calendar-based retention deadline',async()=>{
  const key=`eldara-security/v1/2026-12-06/${randomUUID()}.json`,body=Buffer.from('synthetic-envelope');
  const deadline=new Date();deadline.setUTCFullYear(deadline.getUTCFullYear()+1);
  let retained,exists=false;
  const client={send:async command=>{
    const type=command.constructor.name,args=command.input;
    if(type==='GetBucketLocationCommand')return {LocationConstraint:'ap-south-1'};
    if(type==='GetPublicAccessBlockCommand')return {PublicAccessBlockConfiguration:{BlockPublicAcls:true,IgnorePublicAcls:true,BlockPublicPolicy:true,RestrictPublicBuckets:true}};
    if(type==='GetBucketEncryptionCommand')return {ServerSideEncryptionConfiguration:{Rules:[{ApplyServerSideEncryptionByDefault:{SSEAlgorithm:'AES256'}}]}};
    if(type==='GetObjectLockConfigurationCommand')return {ObjectLockConfiguration:{ObjectLockEnabled:'Enabled'}};
    if(type==='PutObjectCommand'){retained=args;exists=true;return {};}
    if(type==='GetObjectCommand')return {Body:{transformToByteArray:async()=>body}};
    if(type==='GetObjectRetentionCommand')return {Retention:{Mode:'GOVERNANCE',RetainUntilDate:retained.ObjectLockRetainUntilDate}};
    throw Error(type);
  }};
  const store=createEvidenceStore({client,bucket:'synthetic-evidence',region:'ap-south-1',requireObjectLock:true});
  await assert.rejects(store.put(key,body,digest(body)),/retention date/);assert.equal(exists,false);
  await store.put(key,body,digest(body),{retainUntil:deadline.toISOString()});
  assert.equal(retained.ObjectLockMode,'GOVERNANCE');assert.equal(retained.ObjectLockRetainUntilDate.toISOString(),deadline.toISOString());
  assert.equal(retained.BypassGovernanceRetention,undefined);
});
