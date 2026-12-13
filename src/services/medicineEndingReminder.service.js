const { getIndiaClock } = require('../utils/morningReminder.util');
const { TYPE, buildMedicineEndingReminder } = require('../utils/medicineEndingReminder.util');

const createMedicineEndingReminderRunner = ({ repository, send, clock = () => new Date(), logger = console }) => {
  let running = false;
  return async () => {
    if (running) return;
    running = true;
    try {
      const local = getIndiaClock(clock());
      if (!local.afterMorning) return;
      for (const medicine of await repository.findMedicines(local.date)) {
        for (const recipient of await repository.findRecipients(medicine.PatronId, local.date)) {
          const recipientId = recipient.RecipientID;
          const tokens = new Set();
          for (const device of await repository.findDevices(recipientId)) {
            if (tokens.has(device.PushToken)) continue;
            tokens.add(device.PushToken);
            const event = { ScheduleDate: local.date, ReminderType: TYPE,
              SourceID: medicine.MedicineId, RecipientID: recipientId };
            const claim = await repository.claim(event, device);
            if (!claim) continue;
            try {
              if (getIndiaClock(clock()).date !== local.date) {
                await repository.fail(claim, 'event-expired', true); continue;
              }
              // Fresh reads after claiming: an edited/deleted schedule, revoked assignment,
              // preference, logout or switched device must stop a queued/retried send.
              const current = await repository.currentDelivery(medicine.MedicineId,
                medicine.PatronId, recipientId, device, local.date);
              const reminder = current && buildMedicineEndingReminder(current, recipientId, clock());
              if (!reminder) {
                await repository.fail(claim, 'no-longer-eligible', true); continue;
              }
              await send(device, reminder);
              await repository.complete(claim);
            } catch (error) {
              const code = error.code || 'send-failed';
              await repository.fail(claim, code, ['event-expired',
                'messaging/registration-token-not-registered', 'messaging/invalid-registration-token'].includes(code));
            }
          }
        }
      }
    } catch (error) {
      // Do not log names, medicine details, tokens or raw provider errors.
      logger.error('Medicine ending reminder worker unavailable', { code: error.code || 'worker-failed' });
    } finally { running = false; }
  };
};

module.exports = { createMedicineEndingReminderRunner };
