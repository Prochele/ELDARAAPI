const test = require('node:test');
const assert = require('node:assert/strict');
const { validateLoginMobile } = require('../src/utils/loginMobile.util');
const authService = require('../src/services/auth.service');
const db = require('../src/config/db');
const authRepository = require('../src/repositories/auth.repository');
const emailUtil = require('../src/utils/email.util');
const smsUtil = require('../src/utils/sms.util');
const message = 'Email login is not supported. Please enter your registered mobile number to receive an OTP.';

test('email and malformed phone values are rejected before database, reviewer or delivery work', async t => {
  t.mock.method(db, 'query', async () => assert.fail('Invalid phone must not reach the database'));
  t.mock.method(authRepository, 'authenticateUserRepo', async () => assert.fail('Invalid phone must not authenticate'));
  t.mock.method(emailUtil, 'sendOtpEmail', async () => assert.fail('Must not send an OTP'));
  t.mock.method(smsUtil, 'sendOtpSms', async () => assert.fail('Must not send an OTP'));
  for (const value of ['person@example.invalid', ' reviewer@example.invalid ', 'a'.repeat(100)+'@example.invalid', '12', '900abc0000', '1234567890123456', null, {}, ['9000000000']]) {
    const results = [await authService.generateLoginOtp(value), await authService.verifyLoginOtp(value, '123456'),
      await authService.authenticateUserService({ identifier: value, otp: '123456' })];
    for (const result of results) {
      assert.equal(result.success, false); assert.equal(result.data, null);
      assert.equal(result.code, typeof value === 'string' && value.includes('@') ? 'EMAIL_LOGIN_UNSUPPORTED' : 'INVALID_MOBILE_NUMBER');
      if (typeof value === 'string' && value.includes('@')) assert.equal(result.message, message);
    }
  }
});
test('valid phones are trimmed without guessing a country prefix or losing leading zeros', () => {
  for (const value of ['012345','9000000000','012345678901234'])
    assert.deepEqual(validateLoginMobile(' '+value+' '), {mobileNumber:value,error:null});
});
test('every public login route returns a clear HTTP 400 for email before calling authentication', async t => {
  let calls = 0;
  for (const name of ['generateLoginOtp','verifyLoginOtp','authenticateUserService'])
    t.mock.method(authService,name,async()=>{calls++;return {success:true,message:'Fixture OTP ready'};});
  const express = require('express');
  const app = express(); app.use(express.json()); app.use('/auth',require('../src/routes/auth.routes'));
  const server=await new Promise(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));});
  const base=`http://127.0.0.1:${server.address().port}/auth`;
  try {
    for (const [route,method,body] of [
      ['/login/generate-otp','POST',{mobileNumber:'person@example.invalid'}],
      ['/login/generate-otp','POST',{mobileNumber:'person@example.invalid',otp:'123456'}],
      ['/login/verify-otp','POST',{mobileNumber:'person@example.invalid',otp:'123456'}],
      ['/login/complete?mobileNumber=person%40example.invalid&code=123456','GET',null],
      ['/login','POST',{identifier:'person@example.invalid',otp:'123456',deviceUUID:'fixture-device',platform:'ANDROID',appVersion:'1.9.12'}],
    ]) {
      const r=await fetch(base+route,{method,headers:{'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});
      assert.equal(r.status,400); const result=await r.json();
      assert.equal(result.success,false); assert.equal(result.message,message); assert.equal(result.code,'EMAIL_LOGIN_UNSUPPORTED');
    }
    assert.equal(calls,0);
    const valid=await fetch(base+'/login/generate-otp',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({mobileNumber:'9000000000'})});
    assert.equal(valid.status,200); assert.equal((await valid.json()).success,true); assert.equal(calls,1);
  } finally { await new Promise(resolve=>server.close(resolve)); }
});
