const {createHash}=require('node:crypto');
const {GetBucketLocationCommand,GetPublicAccessBlockCommand,GetBucketEncryptionCommand,PutObjectCommand,GetObjectCommand,
  HeadObjectCommand,GetBucketVersioningCommand,GetObjectLockConfigurationCommand,GetObjectRetentionCommand,ListObjectVersionsCommand,DeleteObjectsCommand,DeleteObjectCommand}=require('@aws-sdk/client-s3');
const PREFIX='eldara-security/v1/';
const digest=value=>createHash('sha256').update(value).digest('hex');
const missing=e=>e?.$metadata?.httpStatusCode===404||['NotFound','NoSuchKey'].includes(e?.name);
const createEvidenceStore=({client,bucket,region,requireObjectLock=false})=>{
  if(!bucket||!['ap-south-1','ap-south-2'].includes(region))throw Error('Configure an explicitly selected Indian evidence bucket/region.');
  let validated=false;
  const validate=async()=>{
    const actual=(await client.send(new GetBucketLocationCommand({Bucket:bucket}))).LocationConstraint||'us-east-1';
    if(actual!==region)throw Error('Evidence bucket region does not match the selected Indian region.');
    const access=(await client.send(new GetPublicAccessBlockCommand({Bucket:bucket}))).PublicAccessBlockConfiguration;
    if(!['BlockPublicAcls','IgnorePublicAcls','BlockPublicPolicy','RestrictPublicBuckets'].every(k=>access?.[k]===true))
      throw Error('Evidence bucket public-access blocking is incomplete.');
    const encryption=(await client.send(new GetBucketEncryptionCommand({Bucket:bucket}))).ServerSideEncryptionConfiguration?.Rules;
    if(!encryption?.some(r=>['AES256','aws:kms','aws:kms:dsse'].includes(r.ApplyServerSideEncryptionByDefault?.SSEAlgorithm)))
      throw Error('Evidence bucket default encryption is unverified.');
    if(requireObjectLock&&(await client.send(new GetObjectLockConfigurationCommand({Bucket:bucket}))).ObjectLockConfiguration?.ObjectLockEnabled!=='Enabled')
      throw Error('Evidence bucket retention protection is not enabled.');
    validated=true;
  };
  const keyCheck=key=>{if(typeof key!=='string'||!/^eldara-security\/v1\/\d{4}-\d{2}-\d{2}\/[a-f0-9-]{36}\.json$/.test(key))throw Error('Evidence key is outside the approved prefix.');};
  const read=async key=>{
    keyCheck(key);if(!validated)await validate();
    const result=await client.send(new GetObjectCommand({Bucket:bucket,Key:key}));
    return Buffer.from(await result.Body.transformToByteArray());
  };
  const put=async(key,body,hash,{retainUntil}={})=>{
    keyCheck(key);if(!validated)await validate();
    if(body.length>2097152||digest(body)!==hash)throw Error('Evidence batch hash/size is invalid.');
    const deadline=new Date(retainUntil);
    if(requireObjectLock&&(!Number.isFinite(deadline.getTime())||deadline.getTime()<=Date.now()))throw Error('A future calendar-based evidence retention date is required.');
    try{await client.send(new PutObjectCommand({Bucket:bucket,Key:key,Body:body,ContentType:'application/json',IfNoneMatch:'*',Metadata:{sha256:hash},
      ...(requireObjectLock?{ObjectLockMode:'GOVERNANCE',ObjectLockRetainUntilDate:deadline}:{})}));}
    catch(error){if(error?.$metadata?.httpStatusCode!==412&&error?.name!=='PreconditionFailed')throw error;}
    if(digest(await read(key))!==hash)throw Error('Stored evidence does not match the committed batch.');
    if(requireObjectLock){const saved=(await client.send(new GetObjectRetentionCommand({Bucket:bucket,Key:key}))).Retention;
      if(!['GOVERNANCE','COMPLIANCE'].includes(saved?.Mode)||new Date(saved.RetainUntilDate).getTime()<deadline.getTime())throw Error('Stored evidence retention protection was not confirmed.');}
  };
  const erase=async key=>{
    keyCheck(key);if(!validated)await validate();
    const versioning=(await client.send(new GetBucketVersioningCommand({Bucket:bucket}))).Status;
    if(['Enabled','Suspended'].includes(versioning)){
      let keyMarker,versionMarker,total=0,pages=0;
      do{
        if(++pages>100)throw Error('Evidence version listing exceeded the bounded review limit.');
        const page=await client.send(new ListObjectVersionsCommand({Bucket:bucket,Prefix:key,KeyMarker:keyMarker,VersionIdMarker:versionMarker}));
        const objects=[...(page.Versions||[]),...(page.DeleteMarkers||[])].filter(v=>v.Key===key).map(v=>({Key:key,VersionId:v.VersionId}));
        if(objects.some(v=>typeof v.VersionId!=='string'||!v.VersionId))throw Error('Evidence version identity is missing.');
        total+=objects.length;if(total>10000)throw Error('Evidence versions require a reviewed purge batch.');
        for(let n=0;n<objects.length;n+=1000){const result=await client.send(new DeleteObjectsCommand({Bucket:bucket,Delete:{Objects:objects.slice(n,n+1000)}}));
          if(result.Errors?.length)throw Error('Evidence version removal was not confirmed.');}
        keyMarker=page.IsTruncated?page.NextKeyMarker:undefined;versionMarker=page.NextVersionIdMarker;
        if(page.IsTruncated&&!keyMarker)throw Error('Incomplete evidence version listing.');
      }while(keyMarker);
      const check=await client.send(new ListObjectVersionsCommand({Bucket:bucket,Prefix:key}));
      if([...(check.Versions||[]),...(check.DeleteMarkers||[])].some(v=>v.Key===key))throw Error('Evidence versions remain.');
    }else await client.send(new DeleteObjectCommand({Bucket:bucket,Key:key}));
    try{await client.send(new HeadObjectCommand({Bucket:bucket,Key:key}));throw Error('Evidence object still exists.');}
    catch(error){if(!missing(error))throw error;}
  };
  return {validate,put,read,erase,prefix:PREFIX,digest};
};
module.exports={createEvidenceStore,digest};
