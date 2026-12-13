const { indiaDate } = require('./careWorkflow');

// Match Walking/Wellness: IST calendar dates, rather than a rolling 168 hours.
const facialScanWindow = now => {
  const today = indiaDate(new Date(now).getTime());
  const oldestDate = new Date(Date.parse(`${today}T00:00:00Z`) - 6 * 86400000).toISOString().slice(0, 10);
  const cutoff = new Date(`${oldestDate}T00:00:00+05:30`).toISOString();
  return { today, oldestDate, cutoff, cutoffSql: cutoff.replace('T', ' ').replace('Z', '') };
};

module.exports = { facialScanWindow };
