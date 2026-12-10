const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),mysql=require('mysql2/promise');
const {createCareReportEmailWorker}=require('../src/services/careReportEmail.service');
const socketPath=process.env.MORNING_REMINDER_TEST_SOCKET;
test('report email migration and concurrent retry delivery on isolated MySQL',
  {skip:!socketPath&&'Isolated local socket required'},async t=>{
    assert.match(socketPath,/^\/(?:private\/)?tmp\/eldara-[^/]+\.sock$/);
    const database=`eldara_report_email_test_${process.pid}`;
    const admin=await mysql.createConnection({socketPath,user:'root',multipleStatements:true});
    let pool;
    try {
      await admin.query(`CREATE DATABASE ${database}`);await admin.query(`USE ${database}`);
      await admin.query(`CREATE TABLE CareReport(ID BIGINT PRIMARY KEY,Reason VARCHAR(1000) NOT NULL,
        CreatedAt DATETIME NOT NULL,State ENUM('open','reviewed') NOT NULL DEFAULT 'open') ENGINE=InnoDB;
        INSERT INTO CareReport VALUES(1,'Historical report','2026-12-09 01:00:00','open'),
        (2,'New sample reason','2026-12-10 08:05:00','open');`);
      const migration=fs.readFileSync(path.join(__dirname,'../migrations/20261210_care_report_email.sql'),'utf8');
      await admin.query(migration);await admin.query(migration);
      pool=mysql.createPool({socketPath,user:'root',database,connectionLimit:8});
      const env={CARE_REPORT_EMAIL_ENABLED:'true',CARE_REPORT_EMAIL_START_AT:'2026-12-10T08:00:00Z'};
      await t.test('a failed send keeps the original report and retries later',async()=>{
        await createCareReportEmailWorker({pool,env,send:async()=>{throw new Error('Synthetic failure');}})();
        const [[report]]=await pool.query('SELECT Reason FROM CareReport WHERE ID=2');
        assert.equal(report.Reason,'New sample reason');
        const [[mail]]=await pool.query('SELECT Attempts,SentAt,LeaseToken,NextAttemptAt>UTC_TIMESTAMP() retryDelayed FROM CareReportEmailOutbox WHERE ReportID=2');
        assert.equal(mail.Attempts,1);assert.equal(mail.SentAt,null);assert.equal(mail.LeaseToken,null);assert.equal(mail.retryDelayed,1);
        const [[old]]=await pool.query('SELECT COUNT(*) count FROM CareReportEmailOutbox WHERE ReportID=1');assert.equal(old.count,0);
      });
      await t.test('two workers claim one report once and sent reports do not resend',async()=>{
        await pool.query('UPDATE CareReportEmailOutbox SET NextAttemptAt=UTC_TIMESTAMP()-INTERVAL 1 SECOND');
        let sends=0;
        const send=async payload=>{sends++;assert.equal(payload.reportId,'2');assert.equal(payload.reason,'New sample reason');return {MessageId:'synthetic-accepted'};};
        const a=createCareReportEmailWorker({pool,env,send}),b=createCareReportEmailWorker({pool,env,send});
        await Promise.all([a(),b()]);await a();
        assert.equal(sends,1);
        const [[row]]=await pool.query('SELECT SentAt,ProviderMessageID FROM CareReportEmailOutbox WHERE ReportID=2');
        assert.ok(row.SentAt);assert.equal(row.ProviderMessageID,'synthetic-accepted');
      });
      await t.test('expired leases recover after a worker crash',async()=>{
        await pool.query("INSERT INTO CareReport VALUES(3,'Recoverable report','2026-12-10 08:06:00','open')");
        await pool.query("INSERT INTO CareReportEmailOutbox(ReportID,NextAttemptAt,LeaseToken,LeaseUntil) VALUES(3,UTC_TIMESTAMP(),'expired',UTC_TIMESTAMP()-INTERVAL 1 MINUTE)");
        const sent=[];await createCareReportEmailWorker({pool,env,send:async r=>{sent.push(r.reportId);return {MessageId:'accepted'};}})();assert.deepEqual(sent,['3']);
      });
      await t.test('late committed lower IDs are discovered and old queued rows remain independent of reason content',async()=>{
        await pool.query("INSERT INTO CareReport VALUES(4,'Higher ID first','2026-12-10 08:07:00','open'),(6,'Highest first','2026-12-10 08:08:00','open')");
        const sent=[];const worker=createCareReportEmailWorker({pool,env,send:async r=>{sent.push(r.reportId);return {MessageId:'accepted'};}});
        await worker();await pool.query("INSERT INTO CareReport VALUES(5,'Late committed ID','2026-12-10 08:07:30','open')");await worker();assert.deepEqual(sent,['4','6','5']);
        const [cols]=await pool.query('SHOW COLUMNS FROM CareReportEmailOutbox');assert.equal(cols.some(c=>/reason|body|message(?!id)/i.test(c.Field)),false);
      });
      await t.test('an unavailable mail queue cannot undo a committed report and recovery discovers it',async()=>{
        await pool.query("INSERT INTO CareReport VALUES(7,'Saved while queue unavailable','2026-12-10 08:09:00','open')");
        await assert.rejects(createCareReportEmailWorker({pool:{query:async()=>{throw new Error('Synthetic queue outage');}},env,send:async()=>{throw new Error('Must not send');}})());
        const [[saved]]=await pool.query('SELECT Reason FROM CareReport WHERE ID=7');assert.equal(saved.Reason,'Saved while queue unavailable');
        const sent=[];await createCareReportEmailWorker({pool,env,send:async r=>{sent.push(r.reportId);return {MessageId:'accepted'};}})();assert.deepEqual(sent,['7']);
      });
    } finally {if(pool)await pool.end();await admin.query(`DROP DATABASE IF EXISTS ${database}`);await admin.end();}
  });
