const test = require('node:test');
const assert = require('node:assert/strict');
const { buildCareReportEmail, sendCareReportEmail } = require('../src/utils/email.util');
const { createCareReportEmailWorker, configuration } = require('../src/services/careReportEmail.service');
const env = {CARE_REPORT_EMAIL_ENABLED:'true',CARE_REPORT_EMAIL_START_AT:'2026-12-10T08:00:00Z'};
const report = {reportId:'42',submittedAt:'2026-12-10T08:05:00Z',reason:'Sample report\n<script>alert("test")</script>'};

test('report alert includes the approved reason and exact mailbox, without a fabricated portal link', () => {
  const message = buildCareReportEmail({...report, contactText:'Private conversation must not be copied',phone:'9000000000'});
  assert.deepEqual(message.Destination.ToAddresses,['info@prochele.com']);
  assert.equal(message.Message.Subject.Data,'ELDARA: new conversation report #42');
  assert.ok(message.Message.Body.Text.Data.includes(report.reason));
  assert.match(message.Message.Body.Text.Data,/13:35:00 IST/);
  assert.match(message.Message.Body.Text.Data,/Caretaker Reports/);
  assert.match(message.Message.Body.Html.Data,/&lt;script&gt;/);
  assert.doesNotMatch(message.Message.Body.Html.Data,/<script>|href=/);
  assert.doesNotMatch(JSON.stringify(message),/Private conversation|9000000000/);
});
test('optional hosted portal links require HTTPS and escaped HTML', () => {
  const message=buildCareReportEmail({...report,portalUrl:'https://admin.example.invalid/?a=1&b=2'});
  assert.match(message.Message.Body.Html.Data,/a=1&amp;b=2/);
  for(const portalUrl of ['file:///local/portal.html','javascript:alert(1)','https://user:secret@example.invalid/'])
    assert.throws(()=>buildCareReportEmail({...report,portalUrl}));
  assert.throws(()=>buildCareReportEmail({...report,reportId:'42\r\nBcc:other@example.invalid'}));
  assert.throws(()=>buildCareReportEmail({...report,reason:' '}));
});
test('SES submission is bounded and returns provider acceptance, using an injectable client', async () => {
  let captured;
  const result=await sendCareReportEmail(report,{send:async(command,options)=>{
    captured=command.input;assert.equal(options.abortSignal.aborted,false);return {MessageId:'sample-provider-id'};
  }});
  assert.deepEqual(captured.Destination.ToAddresses,['info@prochele.com']);
  assert.equal(result.MessageId,'sample-provider-id');
});
test('activation requires an explicit valid UTC cutoff and is disabled by default', async () => {
  for(const value of ['', '2026-02-30T00:00:00Z','2026-12-10'])assert.throws(()=>configuration({...env,CARE_REPORT_EMAIL_START_AT:value}));
  let queries=0;
  await createCareReportEmailWorker({pool:{query:async()=>queries++},send:async()=>{},env:{}})();
  assert.equal(queries,0);
});
const fixture = () => {
  const calls=[];let claimed=false;
  const query=async(sql,params)=>{
    calls.push([sql,params]);
    if(sql.includes('FOR UPDATE SKIP LOCKED')){
      if(claimed)return [[]];claimed=true;return [[{...report,attempts:2}]];
    }
    return [{affectedRows:1}];
  };
  return {calls,pool:{query,getConnection:async()=>({query,beginTransaction:async()=>{},commit:async()=>{},rollback:async()=>{},release(){}})}};
};
test('successful delivery marks provider acceptance under its lease', async () => {
  const f=fixture();let sends=0;
  await createCareReportEmailWorker({pool:f.pool,env,send:async payload=>{
    sends++;assert.equal(payload.reason,report.reason);return {MessageId:'accepted'};
  }})();
  assert.equal(sends,1);
  const update=f.calls.find(([sql])=>sql.includes('SET SentAt='));
  assert.equal(update[1][0],'accepted');
  assert.match(update[0],/WHERE ReportID=\? AND LeaseToken=\?/);
});
test('mail failure retries with backoff and logs no reason or email content', async () => {
  const f=fixture(),logs=[];
  await createCareReportEmailWorker({pool:f.pool,env,log:(...args)=>logs.push(args),send:async()=>{
    throw Object.assign(new Error(report.reason),{code:'SES_unavailable'});
  }})();
  assert.equal(f.calls.some(([sql])=>sql.includes('SET SentAt=')),false);
  const retry=f.calls.find(([sql])=>sql.includes('DATE_ADD'));
  assert.equal(retry[1][0],240);
  assert.equal(retry[1][1],'SES_unavailable');
  assert.doesNotMatch(JSON.stringify(logs),/script|Sample report/);
});
test('overlapping ticks from one worker do not overlap mail sends', async () => {
  const f=fixture();let release,sends=0;
  const gate=new Promise(resolve=>{release=resolve;});
  const worker=createCareReportEmailWorker({pool:f.pool,env,send:async()=>{sends++;await gate;return {MessageId:'accepted'};}});
  const first=worker();await new Promise(resolve=>setImmediate(resolve));await worker();
  release();await first;assert.equal(sends,1);
});
test('an unconfirmed provider response is retried instead of being marked delivered', async () => {
  const f=fixture();await createCareReportEmailWorker({pool:f.pool,env,send:async()=>({})})();
  assert.equal(f.calls.some(([sql])=>sql.includes('SET SentAt=')),false);
  assert.equal(f.calls.find(([sql])=>sql.includes('DATE_ADD'))[1][1],'EMAIL_ACCEPTANCE_MISSING');
});
