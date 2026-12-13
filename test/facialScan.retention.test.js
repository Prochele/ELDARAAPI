const test=require('node:test');
const assert=require('node:assert/strict');
const {facialScanWindow}=require('../src/utils/facialScanRetention');
const {createFacialScanService}=require('../src/services/facialScan.service');

test('seven IST scan dates roll at Indian midnight, including month, year and leap boundaries',()=>{
  const before=facialScanWindow('2026-12-13T18:29:59.999Z'),after=facialScanWindow('2026-12-13T18:30:00.000Z');
  assert.deepEqual(before,{today:'2026-12-13',oldestDate:'2026-12-07',cutoff:'2026-12-06T18:30:00.000Z',cutoffSql:'2026-12-06 18:30:00.000'});
  assert.equal(after.today,'2026-12-14');assert.equal(after.oldestDate,'2026-12-08');assert.equal(after.cutoff,'2026-12-07T18:30:00.000Z');
  assert.equal(facialScanWindow('2027-01-01T00:00:00Z').oldestDate,'2026-12-26');
  assert.equal(facialScanWindow('2028-03-01T00:00:00Z').oldestDate,'2028-02-24');
  assert.equal(facialScanWindow(new Date('2026-12-13T09:00:00Z')).cutoff,before.cutoff);
});

test('expiry deletes only facial results in bounded indexed batches, with an exclusive cutoff',async()=>{
  const rows=[500,500,2],calls=[];
  const pool={query:async({sql},args)=>{
    calls.push({sql,args});assert.equal(sql,'DELETE FROM FacialScanResult WHERE ScanCompletedAtUTC<? ORDER BY ScanCompletedAtUTC,ID LIMIT 500');
    assert.deepEqual(args,['2026-12-06 18:30:00.000']);return [{affectedRows:rows.shift()}];
  }};
  assert.deepEqual(await createFacialScanService({pool,clock:()=>new Date('2026-12-13T09:00:00Z')}).cleanup(),{removed:1002});
  assert.equal(calls.length,3);
});

test('a large backlog remains bounded per worker run; failures propagate for worker logging',async()=>{
  let calls=0;const pool={query:async()=>{calls++;return [{affectedRows:500}];}};
  assert.deepEqual(await createFacialScanService({pool}).cleanup(),{removed:50000});assert.equal(calls,100);
  const error=new Error('database unavailable');
  await assert.rejects(createFacialScanService({pool:{query:async()=>{throw error;}}}).cleanup(),e=>e===error);
});
