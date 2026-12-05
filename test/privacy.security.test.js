const test = require('node:test');
const assert = require('node:assert/strict');
const { databaseOptions } = require('../src/config/databaseOptions');
const {privacyOperatorDatabaseOptions}=require('../src/config/privacyOperatorDatabaseOptions');
const { validateUploadedFile, MAX_UPLOAD_BYTES } = require('../src/middlewares/uploadSafety.middleware');
test('database connections require certificate and hostname verification even with a private CA', () => {
  const options = databaseOptions({ DB_HOST:'db.example.invalid', DB_TLS_REJECT_UNAUTHORIZED:'false' });
  assert.equal(options.ssl.rejectUnauthorized, true); assert.equal(options.ssl.verifyIdentity, true);
  assert.deepEqual(options.dateStrings, ['DATE']);
  const certificate = '-----BEGIN CERTIFICATE-----\nexample\n-----END CERTIFICATE-----';
  const privateOptions = databaseOptions({DB_TLS_CA_FILE:'/provider/ca.pem'}, file => {
    assert.equal(file, '/provider/ca.pem'); return certificate;
  });
  assert.equal(privateOptions.ssl.ca, certificate); assert.equal(privateOptions.ssl.rejectUnauthorized, true);
  assert.throws(() => databaseOptions({ DB_TLS_CA:'not a certificate' }), /PEM/);
});
test('private certificate identity is checked separately from the network proxy and needs an explicit CA', () => {
  const certificate = '-----BEGIN CERTIFICATE-----\nexample\n-----END CERTIFICATE-----';
  const events=[];
  const socket={setNoDelay:value=>events.push(['noDelay',value]),
    on:(name,fn)=>{assert.equal(name,'connect');fn();},setKeepAlive:(value,delay)=>events.push(['keepAlive',value,delay])};
  const options=databaseOptions({DB_HOST:'network-proxy.example.invalid',DB_PORT:'12345',DB_TLS_CA:certificate,
    DB_TLS_SERVER_NAME:'verified-private-server'},undefined,args=>{
      assert.deepEqual(args,{host:'network-proxy.example.invalid',port:12345});return socket;
    });
  assert.equal(options.host,'verified-private-server');assert.equal(options.stream(),socket);
  assert.equal(options.ssl.verifyIdentity,true);assert.equal(options.ssl.rejectUnauthorized,true);
  assert.deepEqual(events,[['noDelay',true],['keepAlive',true,0]]);
  assert.throws(()=>databaseOptions({DB_HOST:'proxy',DB_TLS_SERVER_NAME:'name'}),/trusted provider CA/);
  assert.throws(()=>databaseOptions({DB_HOST:'proxy',DB_TLS_CA:certificate,DB_TLS_SERVER_NAME:'bad\nname'}),/trusted provider CA/);
});
test('operator credentials remain explicit and use the same verified remote certificate policy',()=>{
  assert.throws(()=>privacyOperatorDatabaseOptions({DB_HOST:'app-host',DB_USER:'app-user',DB_NAME:'app-db'}),/explicit operator/);
  const options=privacyOperatorDatabaseOptions({PRIVACY_OPERATOR_DATABASE:'disposable',PRIVACY_OPERATOR_USER:'reviewer',
    PRIVACY_OPERATOR_HOST:'proxy.example.invalid',PRIVACY_OPERATOR_CA:require('node:path').join(__dirname,'../certificates/railway-mysql-ca.pem'),
    PRIVACY_OPERATOR_TLS_SERVER_NAME:'verified-private-identity'});
  assert.equal(options.host,'verified-private-identity');assert.equal(options.ssl.verifyIdentity,true);
  assert.equal(options.ssl.rejectUnauthorized,true);assert.equal(options.connectionLimit,2);
  assert.equal(options.user,'reviewer');assert.equal(options.database,'disposable');
  const local=privacyOperatorDatabaseOptions({PRIVACY_OPERATOR_DATABASE:'disposable',PRIVACY_OPERATOR_USER:'reviewer',PRIVACY_OPERATOR_SOCKET:'/tmp/disposable.sock'});
  assert.equal(local.socketPath,'/tmp/disposable.sock');assert.equal(local.ssl,undefined);
});
test('upload checks accept supported signatures and reject renamed executable/mismatched content', () => {
  const cases = [
    ['image/jpeg', Buffer.from([255,216,255,224])],
    ['image/png', Buffer.from([137,80,78,71,13,10,26,10])],
    ['application/pdf', Buffer.from('%PDF-1.7\n')],
    ['image/webp', Buffer.from('RIFF0000WEBP0000')],
    ['image/gif', Buffer.from('GIF89a0000')],
    ['image/heic', Buffer.concat([Buffer.from([0,0,0,24]),Buffer.from('ftypheic0000')])],
  ];
  for (const [mimetype,buffer] of cases) assert.equal(validateUploadedFile({mimetype,buffer}), mimetype);
  for (const file of [
    {mimetype:'image/jpeg',buffer:Buffer.from('MZ executable')},
    {mimetype:'image/png',buffer:Buffer.from('%PDF-1.7\n')},
    {mimetype:'application/javascript',buffer:Buffer.from('alert(1)')},
  ]) assert.throws(() => validateUploadedFile(file), error => error.status === 415);
  assert.throws(() => validateUploadedFile({mimetype:'image/jpeg',buffer:Buffer.alloc(0)}), error => error.status === 400);
  assert.throws(() => validateUploadedFile({mimetype:'image/jpeg',buffer:Buffer.alloc(MAX_UPLOAD_BYTES+1)}), error => error.status === 413);
});
