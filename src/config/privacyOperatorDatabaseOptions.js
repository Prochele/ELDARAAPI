const {databaseOptions}=require('./databaseOptions');

// Operator commands deliberately do not inherit the app's DB_* configuration.
const privacyOperatorDatabaseOptions=(source=process.env)=>{
  if(!source.PRIVACY_OPERATOR_DATABASE||!source.PRIVACY_OPERATOR_USER||
    (!source.PRIVACY_OPERATOR_HOST&&!source.PRIVACY_OPERATOR_SOCKET))
    throw Error('Supply an explicit operator database, user and network host or local socket.');
  const identity={user:source.PRIVACY_OPERATOR_USER,password:source.PRIVACY_OPERATOR_PASSWORD,
    database:source.PRIVACY_OPERATOR_DATABASE,timezone:'Z',connectionLimit:2};
  if(source.PRIVACY_OPERATOR_SOCKET)return {...identity,socketPath:source.PRIVACY_OPERATOR_SOCKET};
  return {...databaseOptions({DB_HOST:source.PRIVACY_OPERATOR_HOST,DB_PORT:source.PRIVACY_OPERATOR_PORT,
    DB_USER:identity.user,DB_PASSWORD:identity.password,DB_NAME:identity.database,
    DB_TLS_CA_FILE:source.PRIVACY_OPERATOR_CA,DB_TLS_SERVER_NAME:source.PRIVACY_OPERATOR_TLS_SERVER_NAME}),...identity};
};
module.exports={privacyOperatorDatabaseOptions};
