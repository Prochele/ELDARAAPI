// Read-only deployment check. Supply credentials through the environment.
// This script neither loads .env implicitly nor prints connection details/errors.
const {databaseOptions}=require('../src/config/databaseOptions');

const classifyFailure=error=>{
  const description=[error?.code,error?.message,error?.cause?.code,error?.cause?.message].join(' ');
  if(/ALTNAME|hostname|altnames|IP address mismatch/i.test(description))return 'CERTIFICATE_IDENTITY_MISMATCH';
  if(/SELF_SIGNED|self.signed|UNABLE_TO_VERIFY|UNABLE_TO_GET_ISSUER/i.test(description))return 'TRUSTED_CA_REQUIRED';
  if(/CERT_HAS_EXPIRED|CERT_NOT_YET_VALID|certificate has expired/i.test(description))return 'CERTIFICATE_DATE_INVALID';
  if(/HANDSHAKE_SSL_ERROR|TLS|SSL|certificate/i.test(description))return 'TLS_VERIFICATION_FAILED';
  return 'CONNECTION_OR_CONFIGURATION_FAILED';
};

const preflight=async(source=process.env,connect=require('mysql2/promise').createConnection)=>{
  if(!source.DB_HOST||!source.DB_USER||!source.DB_NAME)throw Error('Missing explicit database configuration.');
  const {waitForConnections,connectionLimit,...options}=databaseOptions(source);
  const connection=await connect(options);
  try{
    const [probe]=await connection.query('SELECT 1 AS ok');
    const [status]=await connection.query("SHOW SESSION STATUS WHERE Variable_name IN ('Ssl_cipher','Ssl_version')");
    const values=Object.fromEntries(status.map(row=>[row.Variable_name,row.Value]));
    if(Number(probe[0]?.ok)!==1||!values.Ssl_cipher||!/^TLSv1\.[23]$/.test(values.Ssl_version||''))
      throw Error('TLS session verification failed.');
    return {passed:true,certificateVerification:true,certificateIdentityVerification:true,
      identitySource:source.DB_TLS_SERVER_NAME?'explicit-private-certificate-identity':'network-hostname',
      tlsVersion:values.Ssl_version,readOnlyProbe:true};
  }finally{await connection.end();}
};

if(require.main===module)preflight().then(result=>{
  process.stdout.write(JSON.stringify(result)+'\n');
}).catch(error=>{
  process.stderr.write(JSON.stringify({passed:false,reason:classifyFailure(error),
    action:'Verify the trusted provider CA, expected certificate identity and connection configuration. No settings were changed.'})+'\n');
  process.exitCode=1;
});
module.exports={preflight,classifyFailure};
