const test = require('node:test');
const assert = require('node:assert/strict');

const db = require('../src/config/db');
const authRepository = require('../src/repositories/auth.repository');
const emailUtil = require('../src/utils/email.util');
const smsUtil = require('../src/utils/sms.util');
const authService = require('../src/services/auth.service');
const { parseReviewerAccounts } = require('../src/utils/reviewerLogin.util');

const withReviewerEnv = async (fn) => {
  const originalIdentifiers = process.env.PLAY_REVIEWER_LOGIN_IDENTIFIERS;
  const originalIdentifier = process.env.PLAY_REVIEWER_LOGIN_IDENTIFIER;
  const originalOtp = process.env.PLAY_REVIEWER_LOGIN_OTP;

  process.env.PLAY_REVIEWER_LOGIN_IDENTIFIERS = '9000000000,reviewer@example.com';
  delete process.env.PLAY_REVIEWER_LOGIN_IDENTIFIER;
  process.env.PLAY_REVIEWER_LOGIN_OTP = '123456';

  try {
    await fn();
  } finally {
    if (originalIdentifiers === undefined) {
      delete process.env.PLAY_REVIEWER_LOGIN_IDENTIFIERS;
    } else {
      process.env.PLAY_REVIEWER_LOGIN_IDENTIFIERS = originalIdentifiers;
    }

    if (originalIdentifier === undefined) {
      delete process.env.PLAY_REVIEWER_LOGIN_IDENTIFIER;
    } else {
      process.env.PLAY_REVIEWER_LOGIN_IDENTIFIER = originalIdentifier;
    }

    if (originalOtp === undefined) {
      delete process.env.PLAY_REVIEWER_LOGIN_OTP;
    } else {
      process.env.PLAY_REVIEWER_LOGIN_OTP = originalOtp;
    }
  }
};

const reviewAccounts = [
  { userId: 401, roleCode: 'PT', identifiers: ['9000000001'], otp: '111111' },
  { userId: 402, roleCode: 'CT', identifiers: ['9000000002', 'caretaker@example.invalid'], otp: '222222' },
];
const withAccountReviewers = async fn => {
  const original = process.env.PLAY_REVIEWER_ACCOUNTS_JSON;
  process.env.PLAY_REVIEWER_ACCOUNTS_JSON = JSON.stringify(reviewAccounts);
  try { await fn(); } finally {
    if (original === undefined) delete process.env.PLAY_REVIEWER_ACCOUNTS_JSON;
    else process.env.PLAY_REVIEWER_ACCOUNTS_JSON = original;
  }
};

test('account-specific configuration requires pinned IDs, roles and distinct identifiers', () => {
  assert.equal(parseReviewerAccounts('').length, 0);
  assert.equal(parseReviewerAccounts(JSON.stringify(reviewAccounts)).length, 2);
  for (const value of [
    'invalid-json', '{}',
    JSON.stringify([{ ...reviewAccounts[0], userId: 0 }]),
    JSON.stringify([{ ...reviewAccounts[0], roleCode: 'ADMIN' }]),
    JSON.stringify([{ ...reviewAccounts[0], otp: '123' }]),
    JSON.stringify([{ ...reviewAccounts[0], identifiers: [] }]),
    JSON.stringify([reviewAccounts[0], { ...reviewAccounts[1], identifiers: ['9000000001'] }]),
  ]) assert.throws(() => parseReviewerAccounts(value));
});

test('two configured reviewer accounts keep separate reusable codes without SMS/email or broad identity matching', async () => {
  const originalQuery = db.query, originalEmail = emailUtil.sendOtpEmail, originalSms = smsUtil.sendOtpSms;
  const writes = [];
  db.query = async (sql, args) => {
    if (sql.includes('SELECT UserID')) {
      const account = reviewAccounts.find(a => a.identifiers.includes(args[0]));
      assert.ok(account);
      assert.match(sql, /AND UserID = \? AND EXISTS/);
      assert.deepEqual(args.slice(2), [account.userId, account.roleCode]);
      return [[{ UserID: account.userId }]];
    }
    assert.match(sql, /UPDATE UserAuthentication/);
    assert.match(sql, /AuthEventID = 1/);
    writes.push(args);
    return [{ affectedRows: 1 }];
  };
  emailUtil.sendOtpEmail = async () => assert.fail('must not send reviewer SMS/email');
  smsUtil.sendOtpSms = emailUtil.sendOtpEmail;
  try {
    await withAccountReviewers(async () => {
      for (let round = 0; round < 2; round++) {
        for (const account of reviewAccounts) {
          const result = await authService.generateLoginOtp(account.identifiers[0]);
          assert.equal(result.success, true);
          const write = writes.at(-1);
          assert.equal(write[0], account.otp);
          assert.equal(write[2], account.userId);
          assert.ok(write[1].getTime() > Date.now());
          assert.ok(write[1].getTime() <= Date.now() + 180000);
        }
      }
      assert.equal(writes.length, 4);
    });
  } finally { db.query = originalQuery; emailUtil.sendOtpEmail = originalEmail; smsUtil.sendOtpSms = originalSms; }
});

test('configured codes still use normal verification and authentication and refresh expired login windows', async () => {
  const originalQuery = db.query, originalAuthenticate = authRepository.authenticateUserRepo, originalNow = Date.now;
  let clock = originalNow(), prepared = new Map();
  Date.now = () => clock;
  db.query = async (sql, args) => {
    if (sql.includes('SELECT UserID')) return [[{ UserID: args[2] }]];
    if (sql.includes('UPDATE UserAuthentication')) { prepared.set(args[2], args); return [{ affectedRows: 1 }]; }
    assert.match(sql, /CALL sp_verify_login_otp/);
    return [[[{ IsValid: args[1] === reviewAccounts.find(a => a.identifiers.includes(args[0])).otp ? 1 : 0, Message: 'verified' }]]];
  };
  authRepository.authenticateUserRepo = async data => {
    const account = reviewAccounts.find(a => a.identifiers.includes(data.identifier));
    const entry = prepared.get(account.userId);
    assert.equal(data.otp, account.otp);
    assert.ok(entry[1].getTime() > clock);
    return { isValid: 1, userId: account.userId, role: account.roleCode, message: 'Success', sessionToken: 'test-only-session' };
  };
  try {
    await withAccountReviewers(async () => {
      for (const account of reviewAccounts) {
        assert.equal((await authService.verifyLoginOtp(account.identifiers[0], account.otp)).success, true);
        for (let round = 0; round < 2; round++) {
          clock += 24 * 60 * 60 * 1000;
          const result = await authService.authenticateUserService({ identifier: account.identifiers[0], otp: account.otp });
          assert.equal(result.success, true);
          assert.equal(result.data.role, account.roleCode);
        }
      }
    });
  } finally { db.query = originalQuery; authRepository.authenticateUserRepo = originalAuthenticate; Date.now = originalNow; }
});

test('another account code or the old shared code cannot authenticate an account-specific reviewer', async () => {
  const originalQuery = db.query, originalAuthenticate = authRepository.authenticateUserRepo;
  db.query = async () => assert.fail('wrong reviewer codes must not reset authentication records');
  authRepository.authenticateUserRepo = async () => assert.fail('must not authenticate a wrong reviewer code');
  try {
    await withAccountReviewers(async () => {
      for (const account of reviewAccounts) for (const otp of ['000000', '123456', ...reviewAccounts.filter(a => a !== account).map(a => a.otp)]) {
        assert.equal((await authService.verifyLoginOtp(account.identifiers[0], otp)).success, false);
        assert.equal((await authService.authenticateUserService({ identifier: account.identifiers[0], otp })).success, false);
      }
    });
  } finally { db.query = originalQuery; authRepository.authenticateUserRepo = originalAuthenticate; }
});

test('inactive, reassigned or changed-role reviewer identity cannot seed or authenticate', async () => {
  const originalQuery = db.query, originalAuthenticate = authRepository.authenticateUserRepo;
  db.query = async sql => { assert.match(sql, /SELECT UserID/); return [[]]; };
  authRepository.authenticateUserRepo = async () => assert.fail('must not authenticate an unmatched pinned account');
  try {
    await withAccountReviewers(async () => {
      for (const account of reviewAccounts) {
        assert.equal((await authService.authenticateUserService({ identifier: account.identifiers[0], otp: account.otp })).success, false);
      }
    });
  } finally { db.query = originalQuery; authRepository.authenticateUserRepo = originalAuthenticate; }
});

test('ambiguous or different user IDs cannot receive a pinned reviewer code', async () => {
  const originalQuery = db.query;
  try {
    await withAccountReviewers(async () => {
      for (const rows of [[{ UserID: 999 }], [{ UserID: 401 }, { UserID: 401 }]]) {
        db.query = async sql => { assert.match(sql, /SELECT UserID/); return [rows]; };
        assert.equal(await authService.setReviewerOtp('9000000001'), false);
      }
    });
  } finally { db.query = originalQuery; }
});

test('ordinary users retain normal random OTP delivery and authentication', async () => {
  const originalQuery = db.query, originalEmail = emailUtil.sendOtpEmail, originalSms = smsUtil.sendOtpSms, originalAuthenticate = authRepository.authenticateUserRepo;
  const deliveries = [];
  db.query = async (sql, args) => {
    assert.equal(sql, 'CALL sp_generate_login_otp(?)');
    assert.deepEqual(args, ['9000000099']);
    return [[[{ IsValid: 1, OTP: '654321', OTPExpiry: 'test-expiry', EmailID: 'ordinary@example.invalid', MobileNumber: '9000000099', Message: 'OTP generated' }]]];
  };
  emailUtil.sendOtpEmail = async (...args) => deliveries.push(['email', ...args]);
  smsUtil.sendOtpSms = async (...args) => deliveries.push(['sms', ...args]);
  authRepository.authenticateUserRepo = async data => ({ isValid: data.otp === '654321' ? 1 : 0, role: 'PT', message: 'Success', sessionToken: 'test-only-session' });
  try {
    await withAccountReviewers(async () => {
      assert.equal((await authService.generateLoginOtp('9000000099')).success, true);
      assert.deepEqual(deliveries, [['email', 'ordinary@example.invalid', '654321', 'test-expiry'], ['sms', '9000000099', '654321']]);
      assert.equal((await authService.authenticateUserService({ identifier: '9000000099', otp: '654321' })).success, true);
      assert.equal((await authService.authenticateUserService({ identifier: '9000000099', otp: '111111' })).success, false);
    });
  } finally { db.query = originalQuery; emailUtil.sendOtpEmail = originalEmail; smsUtil.sendOtpSms = originalSms; authRepository.authenticateUserRepo = originalAuthenticate; }
});

test('reviewer OTP generation prepares the configured code without sending email or SMS', async () => {
  const originalQuery = db.query;
  const originalSendEmail = emailUtil.sendOtpEmail;
  const originalSendSms = smsUtil.sendOtpSms;
  const calls = [];

  db.query = async (sql, params) => {
    calls.push({ sql, params });

    if (sql.includes('SELECT UserID')) {
      return [[{ UserID: 42 }]];
    }

    if (sql.includes('UPDATE UserAuthentication')) {
      return [{ affectedRows: 1 }];
    }

    throw new Error(`Unexpected SQL: ${sql}`);
  };
  emailUtil.sendOtpEmail = async () => {
    throw new Error('Email should not be sent for reviewer login');
  };
  smsUtil.sendOtpSms = async () => {
    throw new Error('SMS should not be sent for reviewer login');
  };

  try {
    await withReviewerEnv(async () => {
      const result = await authService.generateLoginOtp('9000000000');

      assert.equal(result.success, true);
      assert.equal(result.message, 'Reviewer OTP ready');
      assert.equal(calls.length, 2);
      assert.match(calls[1].sql, /UPDATE UserAuthentication/);
      assert.equal(calls[1].params[0], '123456');
      assert.equal(calls[1].params[2], 42);
    });
  } finally {
    db.query = originalQuery;
    emailUtil.sendOtpEmail = originalSendEmail;
    smsUtil.sendOtpSms = originalSendSms;
  }
});

test('reviewer final login seeds the reusable OTP before authenticating normally', async () => {
  const originalQuery = db.query;
  const originalAuthenticate = authRepository.authenticateUserRepo;
  const calls = [];

  db.query = async (sql, params) => {
    calls.push({ sql, params });

    if (sql.includes('SELECT UserID')) {
      return [[{ UserID: 77 }]];
    }

    if (sql.includes('UPDATE UserAuthentication')) {
      return [{ affectedRows: 0 }];
    }

    if (sql.includes('INSERT INTO UserAuthentication')) {
      return [{ insertId: 1 }];
    }

    throw new Error(`Unexpected SQL: ${sql}`);
  };
  authRepository.authenticateUserRepo = async (loginData) => ({
    isValid: loginData.otp === '123456' ? 1 : 0,
    message: loginData.otp === '123456' ? 'Success' : 'Invalid OTP',
    userId: 77,
    role: 'PTASelf',
    userName: 'Play Reviewer',
    mobileNumber: '9000000000',
    emailId: 'reviewer@example.com',
    sessionToken: 'session-token',
  });

  try {
    await withReviewerEnv(async () => {
      const result = await authService.authenticateUserService({
        identifier: '9000000000',
        otp: '123456',
        deviceUUID: 'PLAY-REVIEW',
        platform: 'ANDROID',
        appVersion: '1.0.0',
      });

      assert.equal(result.success, true);
      assert.equal(result.data.sessionToken, 'session-token');
      assert.equal(calls.length, 3);
      assert.match(calls[2].sql, /INSERT INTO UserAuthentication/);
      assert.equal(calls[2].params[0], 77);
      assert.equal(calls[2].params[1], '123456');
    });
  } finally {
    db.query = originalQuery;
    authRepository.authenticateUserRepo = originalAuthenticate;
  }
});

test('configured reviewer email aliases cannot be used to log in; reviewer phone codes are unchanged',async()=>{
  const original=db.query;
  db.query=async()=>assert.fail('An email alias must be rejected before a reviewer OTP is seeded');
  try {
    await withAccountReviewers(async()=>{
      for(const attempt of [()=>authService.generateLoginOtp('caretaker@example.invalid'),()=>authService.verifyLoginOtp('caretaker@example.invalid','222222'),()=>authService.authenticateUserService({identifier:'caretaker@example.invalid',otp:'222222'})]){
        const result=await attempt(); assert.equal(result.success,false); assert.equal(result.code,'EMAIL_LOGIN_UNSUPPORTED');
      }
    });
  } finally {db.query=original;}
});
