const cron = require('node-cron');
const db = require('../config/db');
const { sendFCM } = require('../utils/fcm.util');

const groupByPatronAndTime = (rows) => {
  const map = {};

  rows.forEach(r => {
    const key = `${r.PatronId}_${r.IntakeTime}`;

    if (!map[key]) {
      map[key] = {
        patronId: r.PatronId,
        time: r.IntakeTime,
        medicines: []
      };
    }

    map[key].medicines.push({
      scheduleId: r.ScheduleId,
      medicineName: r.MedicineName,
      dosage: r.Dosage,
      intakeTypeId: r.IntakeTypeId
    });
  });

  return Object.values(map);
};

const startScheduler = () => {
  cron.schedule('* * * * *', async () => {
    try {
      const [rows] = await db.query(`CALL sp_get_due_medicines()`);

      const data = rows[0] || [];
      const grouped = groupByPatronAndTime(data);

      for (const g of grouped) {
        const [tokensResult] = await db.query(
          `CALL sp_get_push_tokens_by_patron(?)`,
          [g.patronId]
          
        );
     // console.log('Token result:', tokensResult);
        const tokens = (tokensResult[0] || []).map(t => t.PushToken);

        await sendFCM(tokens, g);
      }

    } catch (err) {
      require('../utils/logger.util').error('Medicine scheduler failed', require('../utils/logger.util').safeError(err));
    }
  });

  // Roll out only after the additive migration and compatible mobile clients are ready.
  if (process.env.ENABLE_MORNING_REMINDERS === 'true') {
    const { createMorningReminderRepository } = require('../repositories/morningReminder.repository');
    const { createMorningReminderRunner } = require('./morningReminder.service');
    const { sendScheduleFCM } = require('../utils/fcm.util');
    const run = createMorningReminderRunner({
      repository: createMorningReminderRepository(), send: sendScheduleFCM,
    });
    cron.schedule('* * * * *', run, { timezone: 'Asia/Kolkata', noOverlap: true });
    void run();
  }

  // Task 7 is independent of existing medicine-due and morning schedule jobs.
  // Enable only after its migration and compatible clients have been verified.
  if (process.env.ENABLE_MEDICINE_ENDING_REMINDERS === 'true') {
    const { createMedicineEndingReminderRepository } = require('../repositories/medicineEndingReminder.repository');
    const { createMedicineEndingReminderRunner } = require('./medicineEndingReminder.service');
    const { sendMedicineEndingFCM } = require('../utils/fcm.util');
    const run = createMedicineEndingReminderRunner({
      repository: createMedicineEndingReminderRepository(), send: sendMedicineEndingFCM,
    });
    cron.schedule('* * * * *', run, { timezone: 'Asia/Kolkata', noOverlap: true });
    void run();
  }
};

module.exports = { startScheduler };
