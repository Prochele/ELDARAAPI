const test = require('node:test');
const assert = require('node:assert/strict');
const { databaseOptions } = require('../src/config/databaseOptions');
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
