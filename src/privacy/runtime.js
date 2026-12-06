const {S3Client}=require('@aws-sdk/client-s3');
const {cryptoFromEnvironment}=require('./retentionCrypto');
const {createEvidenceStore}=require('./evidenceStore');
const {createRetentionMaintenance}=require('./retentionMaintenance');
const {createObjectEraser}=require('./objectErasure');
const startPrivacyRuntime=async(pool,audit,{source=process.env,workerMode=false}={})=>{
  if(source.RESTRICTED_RETENTION_ENABLED!=='true'){
    try{const [coverage]=await pool.query('SELECT ID FROM RetentionCoverage LIMIT 1');
      if(coverage.length)throw Error('Do not disable journal coverage after it has started; use a reviewed compatible rollback.');
    }catch(error){if(error.code!=='ER_NO_SUCH_TABLE')throw error;}
    return {stop:async()=>{}};
  }
  const crypto=cryptoFromEnvironment(source),evidenceCrypto=cryptoFromEnvironment(source,'SECURITY_KEYRING_JSON'),region=source.PRIVACY_EVIDENCE_REGION;
  if(crypto.keyFingerprints().some(key=>evidenceCrypto.keyFingerprints().includes(key)))throw Error('Use separately managed care-retention and security evidence keys.');
  if(!source.PRIVACY_EVIDENCE_BUCKET||source.PRIVACY_EVIDENCE_BUCKET===source.AWS_BUCKET||!['ap-south-1','ap-south-2'].includes(region))
    throw Error('Select a separate Indian evidence bucket before enabling restricted retention.');
  for(const table of ['RetentionArchive','RetentionHold','RetentionMutex','RetainedObject','PrivacyEvidenceOutbox','PrivacyEvidenceBatch','PrivacyProcessingEnd','RetentionCoverage','PrivacyRestoreRun'])
    await pool.query(`SELECT 1 FROM ${table} LIMIT 1`);
  const [times]=await pool.query("SELECT TIMESTAMPDIFF(MICROSECOND,'1970-01-01',UTC_TIMESTAMP(3))/1000000 seconds");
  if(!Number.isFinite(Number(times[0]?.seconds))||Math.abs(Number(times[0].seconds)*1000-Date.now())>30000)
    throw Error('Verify database and application UTC clocks before enabling retention.');
  await pool.query('INSERT IGNORE INTO RetentionCoverage(ID,StartedAt) VALUES(1,UTC_TIMESTAMP(3))');
  require('../utils/logger.util').setSecuritySink(event=>audit.record(event));
  if(!workerMode)return {stop:async()=>{await audit.drain();}};
  const requestHandler={connectionTimeout:3000,requestTimeout:15000,socketTimeout:10000};
  const store=createEvidenceStore({client:new S3Client({region,maxAttempts:3,requestHandler}),bucket:source.PRIVACY_EVIDENCE_BUCKET,region,requireObjectLock:true});
  await store.validate();
  if(!source.AWS_BUCKET||!source.AWS_REGION)throw Error('Confirm the clinical object store before enabling retention maintenance.');
  const service=createRetentionMaintenance(pool,{crypto,evidenceCrypto,store,
    eraseObjects:createObjectEraser({client:new S3Client({region:source.AWS_REGION,maxAttempts:3,requestHandler}),bucket:source.AWS_BUCKET})});
  let running=false,lastSuccess=null,failures=0,current;
  const run=async()=>{
    if(running)return;running=true;
    try{
      for(let n=0;n<10;n++)if(!(await service.publish()).published)break;
      if(source.RETENTION_MAINTENANCE_ENABLED==='true'){
        await service.purgeArchives();await service.purgeFiles();await service.purgeClosedEvidence();await service.purgeEvidence();await service.purgeCompletedJobs();
      }
      lastSuccess=new Date().toISOString();
    }catch{failures++;console.error('Restricted retention maintenance needs operator attention.');}
    finally{running=false;}
  };
  const timer=setInterval(()=>{current=run();},60000);if(!workerMode)timer.unref();current=run();
  return {state:()=>({lastSuccess,failures,running}),stop:async()=>{clearInterval(timer);await current;await audit.drain();}};
};
module.exports={startPrivacyRuntime};
