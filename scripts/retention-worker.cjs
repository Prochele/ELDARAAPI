// Separate service: explicit restricted worker credentials, never the API pool.
const mysql=require('mysql2/promise');
const {privacyOperatorDatabaseOptions}=require('../src/config/privacyOperatorDatabaseOptions');
const {createSecurityAudit}=require('../src/privacy/securityAudit');
const {startPrivacyRuntime}=require('../src/privacy/runtime');
(async()=>{
  if(process.env.RESTRICTED_RETENTION_ENABLED!=='true')throw Error('Explicit retention worker configuration is required.');
  const pool=mysql.createPool(privacyOperatorDatabaseOptions());
  try{
    const audit=createSecurityAudit(pool),runtime=await startPrivacyRuntime(pool,audit,{workerMode:true});
    const heartbeat=setInterval(()=>process.stdout.write(JSON.stringify({type:'RETENTION_WORKER_HEARTBEAT',
      at:new Date().toISOString(),...runtime.state(),audit:audit.state()})+'\n'),60000);
    let stopping=false;
    const stop=async()=>{if(stopping)return;stopping=true;clearInterval(heartbeat);await runtime.stop();await pool.end();};
    process.once('SIGTERM',()=>void stop());process.once('SIGINT',()=>void stop());
    process.stdout.write('Restricted retention worker started. No HTTP listener is exposed.\n');
  }catch(error){await pool.end();throw error;}
})().catch(()=>{process.stderr.write('Restricted retention worker could not start; review the protected configuration.\n');process.exitCode=1;});
