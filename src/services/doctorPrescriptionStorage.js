const {S3Client,PutObjectCommand,GetObjectCommand,DeleteObjectCommand}=require('@aws-sdk/client-s3');
const {getSignedUrl}=require('@aws-sdk/s3-request-presigner');
const client=new S3Client({region:process.env.AWS_REGION});
const validKey=key=>/^pta\/\d+\/doctor-prescriptions\/\d+\/[a-f0-9-]{36}\/(image|thumb)\.jpg$/.test(key);
module.exports={
 async put(key,body){if(!validKey(key))throw Error('Invalid prescription storage key');await client.send(new PutObjectCommand({Bucket:process.env.AWS_BUCKET,Key:key,Body:body,ContentType:'image/jpeg',CacheControl:'private, max-age=240'}));},
 async url(key){if(!validKey(key))throw Error('Invalid prescription storage key');return getSignedUrl(client,new GetObjectCommand({Bucket:process.env.AWS_BUCKET,Key:key}),{expiresIn:300});},
 async remove(key){if(!validKey(key))throw Error('Invalid prescription storage key');await client.send(new DeleteObjectCommand({Bucket:process.env.AWS_BUCKET,Key:key}));},
 validKey,
};
