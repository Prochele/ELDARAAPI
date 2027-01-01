const test = require('node:test');
const assert = require('node:assert/strict');
const db = require('../src/config/db');
const deviceRepository = require('../src/repositories/device.repository');
const service = require('../src/services/device.service');
const controller = require('../src/controllers/device.controller');

test('schedule preference updates reject missing/non-boolean switches before any database access', async () => {
  for (const body of [{}, { appointmentRemindersEnabled: 'false', activityRemindersEnabled: true },
    { appointmentRemindersEnabled: true }]) {
    await assert.rejects(service.updateScheduleReminderNotifications(47, body), /must be boolean/);
  }
});

test('device registration uses the authenticated user/session, not a caller-supplied identity', async () => {
  const original = service.saveDeviceToken;
  let saved;
  service.saveDeviceToken = async payload => { saved = payload; return { userId: payload.userId }; };
  try {
    let result;
    const res = { status: () => res, json: value => { result = value; } };
    await controller.saveDeviceToken({
      user: { UserID: 47 }, headers: { authorization: 'Bearer trusted-session' },
      body: { userId: 99, sessionToken: 'untrusted-session', deviceUUID: 'qa-phone',
        pushToken: 'test-token', supportsScheduleReminders: true },
    }, res, error => { throw error; });
    assert.equal(saved.userId, 47);
    assert.equal(saved.sessionToken, 'trusted-session');
    assert.equal(result.data.userId, 47);
  } finally { service.saveDeviceToken = original; }
});

test('before migration, missing schedule tables do not break existing medicine token registration', async () => {
  const originalSave = deviceRepository.saveDeviceToken;
  const originalQuery = db.query;
  let medicineRegistration = false;
  deviceRepository.saveDeviceToken = async () => { medicineRegistration = true; };
  db.query = async () => { throw Object.assign(new Error('Missing new table'), { code: 'ER_NO_SUCH_TABLE' }); };
  try {
    const result = await service.saveDeviceToken({ userId: 47, deviceUUID: 'qa-phone',
      pushToken: 'test-token', sessionToken: 'test-session', supportsScheduleReminders: true });
    assert.equal(medicineRegistration, true);
    assert.deepEqual(result, { userId: 47, scheduleRemindersRegistered: false });
  } finally {
    deviceRepository.saveDeviceToken = originalSave;
    db.query = originalQuery;
  }
});

test('Task 7 registration requires explicit capability and binds it to the authenticated registration', async () => {
  const originalSave = deviceRepository.saveDeviceToken, originalQuery = db.query;
  const queries = [];
  deviceRepository.saveDeviceToken = async () => {};
  db.query = async (sql,args) => { queries.push([sql,args]); return [{ affectedRows:1 }]; };
  try {
    const base = { userId:47,deviceUUID:'qa-phone',pushToken:'test-token',sessionToken:'trusted-session',supportsScheduleReminders:true };
    assert.deepEqual(await service.saveDeviceToken({ ...base,supportsMedicineEndingReminders:true }), {
      userId:47,scheduleRemindersRegistered:true,medicineEndingRemindersRegistered:true,
    });
    const ending = queries.find(([sql]) => sql.includes('INSERT INTO MedicineEndingReminderDevices'));
    const digest = value => require('node:crypto').createHash('sha256').update(value).digest('hex');
    assert.deepEqual(ending[1], ['qa-phone',47,digest('test-token'),digest('trusted-session')]);
    queries.length = 0;
    await service.saveDeviceToken({ ...base,supportsMedicineEndingReminders:'true' });
    assert.ok(queries.some(([sql]) => sql.startsWith('DELETE FROM MedicineEndingReminderDevices')));
    assert.ok(!queries.some(([sql]) => sql.includes('INSERT INTO MedicineEndingReminderDevices')));
    db.query = async sql => {
      if (sql.includes('MedicineEndingReminderDevices')) throw Object.assign(new Error('missing migration'), {code:'ER_NO_SUCH_TABLE'});
      return [{ affectedRows:1 }];
    };
    assert.deepEqual(await service.saveDeviceToken({ ...base,supportsMedicineEndingReminders:true }), {
      userId:47,scheduleRemindersRegistered:true,medicineEndingRemindersRegistered:false,
    });
  } finally { deviceRepository.saveDeviceToken = originalSave; db.query = originalQuery; }
});
