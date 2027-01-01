const test = require('node:test');
const assert = require('node:assert/strict');
const { TYPE, buildMedicineEndingReminder, buildMedicineEndingMessage } = require('../src/utils/medicineEndingReminder.util');
const { createMedicineEndingReminderRunner } = require('../src/services/medicineEndingReminder.service');

const now = new Date('2026-12-13T02:30:00Z');
const medicine = { MedicineId: 42, PatronId: 7, PatronName: 'Fixture Patron',
  MedicineName: 'Fixture medicine', EndDate: '2026-12-14' };
const device = { DeviceUUID: 'fixture-phone', PushToken: 'fixture-token', Platform: 'ANDROID' };

test('ending alert uses 8 AM IST, catches up only the same date and expires at midnight', () => {
  assert.equal(buildMedicineEndingReminder(medicine, 8, new Date('2026-12-13T02:29:59Z')), null);
  const r = buildMedicineEndingReminder(medicine, 8, now);
  assert.equal(r.type, TYPE);
  assert.equal(r.expiresAt, Date.parse('2026-12-13T18:30:00Z'));
  assert.equal(r.body, 'Fixture Patron’s Fixture medicine schedule ends tomorrow. If continuation is needed, consult the doctor and arrange a refill as prescribed.');
  assert.ok(buildMedicineEndingReminder(medicine, 8, new Date('2026-12-13T18:29:59Z')));
  assert.equal(buildMedicineEndingReminder(medicine, 8, new Date('2026-12-13T18:30:00Z')), null);
  assert.equal(buildMedicineEndingReminder({ ...medicine, EndDate: '2026-12-13' }, 8, now), null);
});

test('tomorrow crosses year, month and leap-day boundaries independently of server timezone', () => {
  for (const [utc, end] of [['2026-12-31T02:30:00Z','2027-01-01'],
    ['2028-02-28T02:30:00Z','2028-02-29'],['2028-02-29T02:30:00Z','2028-03-01']]) {
    assert.ok(buildMedicineEndingReminder({ ...medicine, EndDate: end }, 8, new Date(utc)));
  }
});

test('payload is bounded Unicode, Android data-only and iOS visible alert with stable collapse and expiry', () => {
  const long = { ...medicine, MedicineName: '💊'.repeat(255), PatronName: '🙂'.repeat(255) };
  const r = buildMedicineEndingReminder(long, 8, now);
  const android = buildMedicineEndingMessage(device, r, now.getTime());
  assert.equal(android.notification, undefined);
  assert.equal(android.android.priority, 'high');
  assert.equal(android.android.ttl, r.expiresAt - now.getTime());
  assert.equal(android.data.type, 'MEDICINE_ENDING');
  assert.equal(android.data.payload, undefined); // Cannot be mistaken for a due-dose action.
  const ios = buildMedicineEndingMessage({ ...device, Platform: 'IOS' }, r, now.getTime());
  assert.equal(ios.android, undefined);
  assert.equal(ios.apns.payload.aps.alert.body, r.body);
  assert.equal(ios.apns.headers['apns-collapse-id'].length, 64);
  assert.equal(ios.apns.headers['apns-expiration'], String(r.expiresAt / 1000));
  assert.ok(Buffer.byteLength(JSON.stringify(ios)) < 4096);
  assert.equal(long.MedicineName.length, '💊'.repeat(255).length);
  assert.throws(() => buildMedicineEndingMessage(device, r, r.expiresAt), { code: 'event-expired' });
});

const harness = (overrides = {}) => {
  const sent = [], failures = [], completed = [], claimed = new Set();
  const repository = {
    findMedicines: async () => [medicine],
    findRecipients: async () => [{ RecipientID: 7 }, { RecipientID: 8 }, { RecipientID: 9 }],
    findDevices: async id => [{ ...device, DeviceUUID: `phone-${id}`, PushToken: `token-${id}` }],
    claim: async (event, d) => {
      const id = `${event.ScheduleDate}-${event.ReminderType}-${event.SourceID}-${event.RecipientID}-${d.DeviceUUID}`;
      if (claimed.has(id)) return null;
      claimed.add(id); return id;
    },
    currentDelivery: async () => medicine,
    complete: async id => completed.push(id),
    fail: async (...args) => failures.push(args),
    ...overrides,
  };
  return { repository, sent, failures, completed,
    send: async (d,r) => sent.push([d,r]), logger: { error: () => {} }, clock: () => now };
};

test('each eligible recipient/phone gets one alert per medicine and repeated ticks do not resend', async () => {
  const h = harness(); const run = createMedicineEndingReminderRunner(h);
  await run(); await run();
  assert.deepEqual(h.sent.map(([,r]) => r.recipientId), ['7','8','9']);
  assert.equal(h.completed.length, 3);
  const duplicate = harness({ findDevices: async () => [device, { ...device, DeviceUUID: 'duplicate' }] });
  await createMedicineEndingReminderRunner(duplicate)();
  assert.equal(duplicate.sent.length, 3);
});

test('deleted/extended schedules, revoked access, disabled settings and stale sessions are rechecked after claim', async () => {
  const h = harness({ currentDelivery: async () => null });
  await createMedicineEndingReminderRunner(h)();
  assert.equal(h.sent.length, 0);
  assert.equal(h.failures.length, 3);
  assert.ok(h.failures.every(([,code,permanent]) => code === 'no-longer-eligible' && permanent));
  const updated = harness({ currentDelivery: async () => ({ ...medicine, MedicineName: 'Current name' }) });
  await createMedicineEndingReminderRunner(updated)();
  assert.match(updated.sent[0][1].body, /Current name/);
});

test('provider failures retry, invalid tokens stop, and no failed send is marked successful', async () => {
  for (const [code, permanent] of [['messaging/server-unavailable',false],['messaging/invalid-registration-token',true]]) {
    const h = harness(); h.send = async () => { throw Object.assign(new Error('fixture'), { code }); };
    await createMedicineEndingReminderRunner(h)();
    assert.equal(h.completed.length, 0);
    assert.equal(h.failures.length, 3);
    assert.ok(h.failures.every(([,failure,stop]) => failure === code && stop === permanent));
  }
});

test('runner never overlaps and a midnight crossing prevents the remaining sends', async () => {
  let release, count = 0;
  const h = harness({ findMedicines: () => { count++; return new Promise(resolve => { release = resolve; }); } });
  const run = createMedicineEndingReminderRunner(h);
  const first = run(); await run(); assert.equal(count, 1); release([]); await first;
  const midnight = harness(); let ticks = 0;
  midnight.clock = () => ++ticks === 1 ? now : new Date('2026-12-13T18:30:00Z');
  await createMedicineEndingReminderRunner(midnight)();
  assert.equal(midnight.sent.length, 0);
  assert.ok(midnight.failures.every(([,code]) => code === 'event-expired'));
  const early = harness(); early.clock = () => new Date('2026-12-13T02:29:00Z');
  await createMedicineEndingReminderRunner(early)(); assert.equal(early.sent.length, 0);
});
