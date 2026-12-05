// Usage: node scripts/privacy-operations.cjs queue|inspect <request-id>|review <request-id> <decision.json>
// No dotenv loading: use a deliberately configured, restricted operator DB account.
// Review writes require both an explicit approval flag and a decision file.
const fs=require('node:fs');
const mysql=require('mysql2/promise');
const {createPrivacyOperations}=require('../src/privacy/operations');
const main=async()=>{
  const [command,id,file]=process.argv.slice(2);
  if(!['queue','inspect','review'].includes(command))throw Error('Use queue, inspect <request-id>, or review <request-id> <decision.json>.');
  if(!process.env.PRIVACY_OPERATOR_DATABASE||!process.env.PRIVACY_OPERATOR_USER)
    throw Error('Configure the explicit PRIVACY_OPERATOR_* connection; application .env is not loaded.');
  if(command==='review'&&process.env.PRIVACY_OPERATOR_REVIEW_APPROVED!=='true')throw Error('Review writes require explicit operator approval.');
  const pool=mysql.createPool({
    host:process.env.PRIVACY_OPERATOR_HOST||'127.0.0.1',
    port:Number(process.env.PRIVACY_OPERATOR_PORT||3306),
    user:process.env.PRIVACY_OPERATOR_USER,password:process.env.PRIVACY_OPERATOR_PASSWORD,
    database:process.env.PRIVACY_OPERATOR_DATABASE,
    ssl:process.env.PRIVACY_OPERATOR_SOCKET?undefined:{rejectUnauthorized:true,verifyIdentity:true,...(process.env.PRIVACY_OPERATOR_CA?{ca:fs.readFileSync(process.env.PRIVACY_OPERATOR_CA,'utf8')}:{})},
    ...(process.env.PRIVACY_OPERATOR_SOCKET?{socketPath:process.env.PRIVACY_OPERATOR_SOCKET}:{}),
    timezone:'Z',connectionLimit:2,
  });
  try{
    const ops=createPrivacyOperations(pool);
    const result=command==='queue'?await ops.queue():command==='inspect'?await ops.inspect(id):await ops.transition(id,JSON.parse(fs.readFileSync(file,'utf8')));
    process.stdout.write(JSON.stringify(result,null,2)+'\n');
  }finally{await pool.end();}
};
main().catch(error=>{process.stderr.write((error.status?error.message:'Operation failed; review configuration or the local error without exposing credentials.')+'\n');process.exitCode=1;});
