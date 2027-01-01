const { getIndiaClock } = require('./morningReminder.util');
const plusDays = (date, days) =>
  new Date(Date.parse(`${date}T00:00:00Z`) + days * 86400000).toISOString().slice(0, 10);
const { createHash } = require('node:crypto');

const TYPE = 'MEDICINE_ENDING';
const preview = (value, limit) => {
  const chars = Array.from(String(value || '').replace(/[\r\n\t]+/g, ' ').trim());
  return chars.length > limit ? `${chars.slice(0, limit).join('')}…` : chars.join('');
};

const buildMedicineEndingReminder = (medicine, recipientId, now = new Date()) => {
  const local = getIndiaClock(now);
  if (!local.afterMorning || medicine.EndDate !== plusDays(local.date, 1)) return null;
  const name = preview(medicine.MedicineName, 80);
  const person = preview(medicine.PatronName, 60) || 'Account holder';
  if (!name) return null;
  return {
    id: `medicine-ending-${recipientId}-${local.date}-${medicine.MedicineId}`,
    type: TYPE, recipientId: String(recipientId), sourceId: String(medicine.MedicineId),
    patronId: String(medicine.PatronId),
    date: local.date, time: '08:00:00', title: 'Medicine schedule ending',
    body: `${person}’s ${name} schedule ends tomorrow. If continuation is needed, consult the doctor and arrange a refill as prescribed.`,
    expiresAt: Date.parse(`${plusDays(local.date, 1)}T00:00:00+05:30`),
  };
};

const buildMedicineEndingMessage = (device, reminder, now = Date.now()) => {
  if (reminder.expiresAt <= now) throw Object.assign(new Error('Alert expired'), { code: 'event-expired' });
  const data = {
    type: TYPE, title: reminder.title, body: reminder.body, reminderId: reminder.id,
    recipientId: reminder.recipientId, sourceId: reminder.sourceId,
    patronId: reminder.patronId,
    scheduleDate: reminder.date, expiresAt: String(reminder.expiresAt),
  };
  if (device.Platform === 'IOS') return {
    token: device.PushToken, data,
    apns: {
      headers: { 'apns-priority': '10', 'apns-push-type': 'alert',
        'apns-collapse-id': createHash('sha256').update(reminder.id).digest('hex'),
        'apns-expiration': String(Math.floor(reminder.expiresAt / 1000)) },
      payload: { aps: { alert: { title: reminder.title, body: reminder.body },
        sound: 'default', threadId: `eldara-medicine-ending-${reminder.recipientId}-${reminder.date}` } },
    },
  };
  return { token: device.PushToken, data,
    android: { priority: 'high', ttl: Math.max(0, reminder.expiresAt - now) } };
};

module.exports = { TYPE, plusDays, buildMedicineEndingReminder, buildMedicineEndingMessage };
