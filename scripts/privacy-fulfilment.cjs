// Preview and execute ONLY a separately reviewed privacy case. No .env loading.
// Never expose the operator connection or preview on a public HTTP endpoint.
const fs=require('node:fs');
const mysql=require('mysql2/promise');
const {createPrivacyFulfilment}=require('../src/privacy/fulfilment');
const {privacyOperatorDatabaseOptions}=require('../src/config/privacyOperatorDatabaseOptions');
const main=async()=>{
  const [command,id,scopeOrFile]=process.argv.slice(2);
  if(!['preview','execute'].includes(command))throw Error('Use preview <request-id> <scope> or execute <request-id> <approved-plan.json>.');
  if(!process.env.PRIVACY_OPERATOR_DATABASE||!process.env.PRIVACY_OPERATOR_USER)throw Error('Configure the explicit PRIVACY_OPERATOR_* connection. Application .env is not loaded.');
  if(command==='execute'&&process.env.PRIVACY_OPERATOR_FULFILMENT_APPROVED!=='true')throw Error('Execution needs explicit fulfilment authorisation.');
  const pool=mysql.createPool(privacyOperatorDatabaseOptions());
  try{
    const input=command==='execute'?JSON.parse(fs.readFileSync(scopeOrFile,'utf8')):null;
    let eraseOwnedObjects;
    if((input?.scope||scopeOrFile)==='ERASE_OWNED_FILES'){
      if(!process.env.PRIVACY_OPERATOR_S3_BUCKET||!process.env.PRIVACY_OPERATOR_S3_REGION)throw Error('Set the explicitly reviewed PRIVACY_OPERATOR_S3_BUCKET and PRIVACY_OPERATOR_S3_REGION.');
      const {S3Client}=require('@aws-sdk/client-s3');
      eraseOwnedObjects=require('../src/privacy/objectErasure').createObjectEraser({client:new S3Client({region:process.env.PRIVACY_OPERATOR_S3_REGION}),bucket:process.env.PRIVACY_OPERATOR_S3_BUCKET});
    }
    const service=createPrivacyFulfilment(pool,{eraseOwnedObjects});
    const result=command==='preview'?await service.preview(id,scopeOrFile):await service.execute(id,{...input,executionApproved:true});
    if(eraseOwnedObjects)result.objectStoreFingerprint=eraseOwnedObjects.storeFingerprint;
    process.stdout.write(JSON.stringify(result,null,2)+'\n');
  }finally{await pool.end();}
};
main().catch(error=>{process.stderr.write((error.status?error.message:'Fulfilment failed. Review the restricted operator configuration; do not expose credentials or personal data.')+'\n');process.exitCode=1;});
