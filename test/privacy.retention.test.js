const test=require('node:test');
const assert=require('node:assert/strict');
const {calendarYearAfter,enforceRetentionFloor}=require('../src/privacy/retentionPolicy');

test('calendar-year floor covers a leap year rather than using 365 days',()=>{
  assert.equal(calendarYearAfter('2027-06-01T10:00:00Z'),'2028-06-01T10:00:00.000Z');
  assert.equal(calendarYearAfter('2028-02-29T10:00:00Z'),'2029-03-01T10:00:00.000Z');
  assert.equal(calendarYearAfter('2027-03-01T00:15:00+05:30'),'2028-02-29T18:45:00.000Z');
  const start=Date.parse('2027-06-01T10:00:00Z');
  assert.equal(Date.parse(calendarYearAfter(start))-start,366*86400000);
});

test('DPDP-era erasure refuses missing processing evidence and an artificially shortened date',()=>{
  const now=Date.parse('2028-05-31T10:00:00Z');
  assert.throws(()=>enforceRetentionFloor({eraseNotBefore:new Date(now).toISOString()},{now}),/verified last-processing/);
  assert.throws(()=>enforceRetentionFloor({eraseNotBefore:new Date(now).toISOString(),dpdpLastProcessedAt:'2027-06-01T10:00:00Z',
    processingEvidenceReference:'case:stopped-sync'},{now}),/minimum or hold/);
});

test('reviewed erasure is eligible after the full period, while a longer or open legal hold still blocks it',()=>{
  const now=Date.parse('2028-06-01T10:00:00Z');
  const review={eraseNotBefore:new Date(now).toISOString(),dpdpLastProcessedAt:'2027-06-01T10:00:00Z',processingEvidenceReference:'case:stopped-sync'};
  assert.equal(enforceRetentionFloor(review,{now}).earliestPermittedAt,new Date(now).toISOString());
  for(const until of ['2029-01-01T00:00:00Z',null])assert.throws(()=>enforceRetentionFloor({...review,
    lawfulHolds:[{reason:'Active statutory investigation',evidenceReference:'legal:hold-1',until}]},{now}),/hold/);
});

test('current pre-commencement erasure is purpose-based and still respects a documented hold',()=>{
  const now=Date.parse('2026-12-05T10:00:00Z');
  assert.equal(enforceRetentionFloor({eraseNotBefore:new Date(now).toISOString()},{now}).earliestPermittedAt,null);
  assert.throws(()=>enforceRetentionFloor({eraseNotBefore:new Date(now).toISOString(),lawfulHolds:[{
    reason:'Accounting evidence retention',evidenceReference:'finance:FY2026',until:'2035-04-01T00:00:00Z',
  }]},{now}),/minimum or hold/);
});
