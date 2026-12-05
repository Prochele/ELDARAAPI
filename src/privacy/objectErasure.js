const {GetBucketVersioningCommand,ListObjectVersionsCommand,DeleteObjectsCommand,DeleteObjectCommand,HeadObjectCommand}=require('@aws-sdk/client-s3');
const {fail}=require('./domain');
const {createHash}=require('node:crypto');

// The caller must have verified subject ownership, stopped writers and approved
// the retention decision. No prefix-wide deletion or bucket deletion is allowed.
const createObjectEraser=({client,bucket})=>{
  if(!client||typeof bucket!=='string'||!bucket)throw Error('An explicit object-store client and bucket are required.');
  const versions=async key=>{
    const found=[];let keyMarker,versionMarker;
    for(let page=0;page<100;page++){
      const result=await client.send(new ListObjectVersionsCommand({Bucket:bucket,Prefix:key,KeyMarker:keyMarker,VersionIdMarker:versionMarker}));
      for(const item of [...result.Versions||[],...result.DeleteMarkers||[]])
        if(item.Key===key)found.push({Key:key,VersionId:item.VersionId});
      if(found.length>10000)fail('This object needs a separately reviewed batch-erasure procedure.',409);
      if(!result.IsTruncated)return found;
      if(!result.NextKeyMarker)fail('Object version listing could not be verified.',409);
      keyMarker=result.NextKeyMarker;versionMarker=result.NextVersionIdMarker;
    }
    fail('Object version listing exceeded the bounded review limit.',409);
  };
  const absent=async key=>{
    try{await client.send(new HeadObjectCommand({Bucket:bucket,Key:key}));return false;}
    catch(error){if(['NotFound','NoSuchKey'].includes(error.name)||error.$metadata?.httpStatusCode===404)return true;throw error;}
  };
  const erase=async({userId,files})=>{
    if(!Number.isSafeInteger(Number(userId))||Number(userId)<=0||!Array.isArray(files)||files.length>500)fail('A bounded verified subject-file plan is required.',409);
    const prefix=`pta/${Number(userId)}/`;
    const keys=[...new Set(files.map(file=>file.s3_key))];
    if(keys.some(key=>typeof key!=='string'||!key.startsWith(prefix)||key.length<=prefix.length||key.includes('..')))
      fail('An object key is outside the reviewed subject scope.',403);
    const status=await client.send(new GetBucketVersioningCommand({Bucket:bucket}));
    const versioned=['Enabled','Suspended'].includes(status.Status);let removedVersions=0;
    for(const key of keys){
      if(versioned){
        const all=await versions(key);
        if(all.some(item=>typeof item.VersionId!=='string'||!item.VersionId))fail('An object version identifier is missing.',409);
        for(let offset=0;offset<all.length;offset+=1000){
          const result=await client.send(new DeleteObjectsCommand({Bucket:bucket,Delete:{Objects:all.slice(offset,offset+1000),Quiet:true}}));
          if(result.Errors?.length)fail('Object deletion was not fully confirmed. Review object-lock, retention and permissions before retrying.',409);
        }
        removedVersions+=all.length;
        if((await versions(key)).length)fail('Object versions remain after erasure. Do not complete the request.',409);
      }else await client.send(new DeleteObjectCommand({Bucket:bucket,Key:key}));
      if(!(await absent(key)))fail('The object remains accessible after erasure. Do not complete the request.',409);
    }
    return {objects:keys.length,removedVersions,versioned,verified:true};
  };
  erase.storeFingerprint=createHash('sha256').update(bucket).digest('hex');
  return erase;
};
module.exports={createObjectEraser};
