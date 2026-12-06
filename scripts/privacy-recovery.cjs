// Never resumes service. Reconcile only a restored, isolated database.
const fs=require('node:fs'),mysql=require('mysql2/promise');
const {privacyOperatorDatabaseOptions}=require('../src/config/privacyOperatorDatabaseOptions');
const {cryptoFromEnvironment}=require('../src/privacy/retentionCrypto');
const {makeRecoveryBundle,reconcileRecovery}=require('../src/privacy/recovery');
(async()=>{
  const [action,file]=process.argv.slice(2),plan=JSON.parse(fs.readFileSync(file,'utf8'));
  if(!['export','reconcile'].includes(action))throw Error('Choose export or reconcile.');
  if(action==='reconcile'&&process.env.PRIVACY_RESTORE_APPROVED!=='true')throw Error('Explicit isolated-restore authorisation is required.');
  const evidenceCrypto=cryptoFromEnvironment(process.env,'SECURITY_KEYRING_JSON'),pool=mysql.createPool(privacyOperatorDatabaseOptions());
  try{
    if(action==='export'){
      const bundle=await makeRecoveryBundle(pool,plan,{evidenceCrypto});
      fs.writeFileSync(plan.outputFile,JSON.stringify(bundle),{mode:0o600,flag:'wx'});
      process.stdout.write('Encrypted recovery bundle saved. No normal service was started.\n');
    }else{
      const bundle=JSON.parse(fs.readFileSync(plan.bundleFile,'utf8'));
      const result=await reconcileRecovery(pool,bundle,plan,{crypto:cryptoFromEnvironment(),evidenceCrypto});
      process.stdout.write(JSON.stringify(result)+'\n');
    }
  }finally{await pool.end();}
})().catch(()=>{process.stderr.write('Recovery preparation failed. Keep the target isolated and review coverage, keys, authorisation and the protected plan.\n');process.exitCode=1;});
