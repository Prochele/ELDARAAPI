// Explicit operator connection and protected JSON plan; no .env loading.
const fs=require('node:fs'),mysql=require('mysql2/promise');
const {privacyOperatorDatabaseOptions}=require('../src/config/privacyOperatorDatabaseOptions');
const {cryptoFromEnvironment}=require('../src/privacy/retentionCrypto');
const {operateRetention}=require('../src/privacy/retentionOperations');
(async()=>{
  const plan=JSON.parse(fs.readFileSync(process.argv[2],'utf8'));
  if(plan.action!=='status'&&process.env.PRIVACY_OPERATOR_RETENTION_APPROVED!=='true')throw Error('Explicit retention-operation authorisation is required.');
  const pool=mysql.createPool(privacyOperatorDatabaseOptions());
  try{const result=await operateRetention(pool,plan,{evidenceCrypto:plan.action==='status'?null:cryptoFromEnvironment(process.env,'SECURITY_KEYRING_JSON')});
    process.stdout.write(JSON.stringify(result)+'\n');}finally{await pool.end();}
})().catch(()=>{process.stderr.write('Retention operation failed. Review the restricted plan, connection and authorisation; no raw error is printed.\n');process.exitCode=1;});
