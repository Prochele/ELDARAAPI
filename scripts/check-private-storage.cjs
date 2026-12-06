// Read control metadata and exercise one fresh encrypted synthetic object only.
// Never lists or reads customer objects or changes bucket settings.
const fs=require('node:fs'),{randomUUID}=require('node:crypto');
const {S3Client}=require('@aws-sdk/client-s3');
const {createEvidenceStore,digest}=require('../src/privacy/evidenceStore');
(async()=>{
  const source={...require('dotenv').parse(fs.readFileSync('.env')),...process.env};
  const client=new S3Client({region:source.AWS_REGION,maxAttempts:2,requestHandler:{connectionTimeout:3000,requestTimeout:15000},
    ...(source.AWS_ACCESS_KEY_ID?{credentials:{accessKeyId:source.AWS_ACCESS_KEY_ID,secretAccessKey:source.AWS_SECRET_ACCESS_KEY,sessionToken:source.AWS_SESSION_TOKEN}}:{})});
  const store=createEvidenceStore({client,bucket:source.AWS_BUCKET,region:source.AWS_REGION});
  const key=`eldara-security/v1/${new Date().toISOString().slice(0,10)}/${randomUUID()}.json`;
  let attempted=false,verified=false,removed=false;
  try{
    await store.validate();
    const body=Buffer.from(JSON.stringify(require('../src/privacy/retentionCrypto').createRetentionCrypto({current:'disposable',keys:{disposable:require('node:crypto').randomBytes(32).toString('base64')}})
      .seal({synthetic:true,record:'No customer data'}, {kind:'STORAGE_CHECK',id:randomUUID()})));
    attempted=true;await store.put(key,body,digest(body));verified=true;
  }finally{if(attempted){await store.erase(key);removed=true;}client.destroy();}
  const receipt={checkedAt:new Date().toISOString(),indianPrivateEncryptedBucketValidated:true,syntheticEncryptedObjectVerified:verified,
    syntheticObjectRemoved:removed,customerObjectsAccessed:false,bucketSettingsChanged:false,objectLockTested:false,
    limitation:'Existing clinical bucket check only; dedicated protected evidence bucket is not deployed.'};
  fs.writeFileSync('evidence/private-storage-check.json',JSON.stringify(receipt,null,2)+'\n');
  process.stdout.write(JSON.stringify(receipt)+'\n');
})().catch(()=>{process.stderr.write('Storage exercise failed; inspect the restricted provider diagnostics and synthetic-object cleanup before release. No credentials are printed.\n');process.exitCode=1;});
