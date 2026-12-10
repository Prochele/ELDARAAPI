const { randomUUID } = require('node:crypto');

const errorCode = error => String(error?.code || error?.name || 'delivery-failed')
  .replace(/[^a-zA-Z0-9_.-]/g, '').slice(0, 80) || 'delivery-failed';

const configuration = env => {
  const startAt = String(env.CARE_REPORT_EMAIL_START_AT || '');
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(startAt) ||
      !Number.isFinite(Date.parse(startAt)) || new Date(startAt).toISOString() !== startAt.replace('Z', '.000Z')) {
    throw Object.assign(new Error('A valid UTC report email activation timestamp is required'), {code:'REPORT_EMAIL_START_REQUIRED'});
  }
  return { startAt: startAt.replace('T', ' ').replace('Z', ''), portalUrl: env.CARE_REPORT_ADMIN_PORTAL_URL || '' };
};

// Discovery is independent of report submission: even an unavailable mail queue
// cannot roll back a saved report. Reasons are read from CareReport, not copied.
const createCareReportEmailWorker = ({ pool, send, env = process.env, log = () => {} }) => {
  let running = false;
  return async () => {
    if (running || env.CARE_REPORT_EMAIL_ENABLED !== 'true') return;
    running = true;
    try {
      const config = configuration(env);
      await pool.query(`INSERT IGNORE INTO CareReportEmailOutbox(ReportID,NextAttemptAt)
        SELECT R.ID,UTC_TIMESTAMP() FROM CareReport R LEFT JOIN CareReportEmailOutbox O ON O.ReportID=R.ID
        WHERE O.ReportID IS NULL AND R.CreatedAt>=? ORDER BY R.ID LIMIT 100`, [config.startAt]);
      for (let i = 0; i < 10; i++) {
        const db = await pool.getConnection();
        let report;
        const token = randomUUID();
        try {
          await db.beginTransaction();
          const [rows] = await db.query(`SELECT CAST(O.ReportID AS CHAR) reportId,O.Attempts attempts,
            R.Reason reason,DATE_FORMAT(R.CreatedAt,'%Y-%m-%dT%H:%i:%sZ') submittedAt
            FROM CareReportEmailOutbox O JOIN CareReport R ON R.ID=O.ReportID
            WHERE O.SentAt IS NULL AND O.NextAttemptAt<=UTC_TIMESTAMP()
            AND (O.LeaseUntil IS NULL OR O.LeaseUntil<=UTC_TIMESTAMP())
            ORDER BY O.NextAttemptAt,O.ReportID LIMIT 1 FOR UPDATE SKIP LOCKED`);
          report = rows[0];
          if (report) await db.query(`UPDATE CareReportEmailOutbox SET Attempts=Attempts+1,
            LeaseToken=?,LeaseUntil=UTC_TIMESTAMP()+INTERVAL 5 MINUTE WHERE ReportID=?`, [token, report.reportId]);
          await db.commit();
        } catch (error) {
          await db.rollback();
          throw error;
        } finally { db.release(); }
        if (!report) break;
        try {
          const result = await send({...report, portalUrl:config.portalUrl});
          if (!result?.MessageId) throw Object.assign(new Error('Email acceptance was not confirmed'), {code:'EMAIL_ACCEPTANCE_MISSING'});
          await pool.query(`UPDATE CareReportEmailOutbox SET SentAt=UTC_TIMESTAMP(),ProviderMessageID=?,
            LeaseToken=NULL,LeaseUntil=NULL,LastErrorCode=NULL WHERE ReportID=? AND LeaseToken=?`,
          [String(result.MessageId).slice(0,200), report.reportId, token]);
        } catch (error) {
          const delay = Math.min(3600, 60 * 2 ** Math.min(Number(report.attempts) || 0, 6));
          await pool.query(`UPDATE CareReportEmailOutbox SET NextAttemptAt=DATE_ADD(UTC_TIMESTAMP(),INTERVAL ? SECOND),
            LeaseToken=NULL,LeaseUntil=NULL,LastErrorCode=? WHERE ReportID=? AND LeaseToken=?`,
          [delay, errorCode(error), report.reportId, token]);
          log('Report email will retry', {reportId:report.reportId, code:errorCode(error)});
        }
      }
    } finally { running = false; }
  };
};

const startCareReportEmailWorker = () => {
  if (process.env.CARE_REPORT_EMAIL_ENABLED !== 'true') return null;
  const log = (...args) => require('../utils/logger.util').warn(...args);
  const worker = createCareReportEmailWorker({
    pool:require('../config/db'), send:require('../utils/email.util').sendCareReportEmail, log,
  });
  const tick = () => worker().catch(error => log('Report email worker unavailable', {code:errorCode(error)}));
  const timer = setInterval(tick, 30000);
  timer.unref();
  tick();
  return timer;
};
module.exports = { createCareReportEmailWorker, startCareReportEmailWorker, configuration };
