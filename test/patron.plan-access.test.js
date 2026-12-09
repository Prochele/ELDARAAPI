const test = require('node:test');
const assert = require('node:assert/strict');
const { partition, entitlement, validateSelection } = require('../src/billing/patronAccess');
const patrons = Array.from({ length: 5 }, (_, n) => ({ UserID: n + 2 }));
const premium = { PlanCode: 'PREMIUM', MonthlyPrice: 799, PlanEndDate: '2030-01-01T00:00:00Z' };
test('patron allowances are 0, 2 and 5 in addition to Self, including free Family', () => {
  assert.equal(entitlement({ PlanCode: 'BASIC', MonthlyPrice: 0 }).patronLimit, 0);
  assert.equal(entitlement({ PlanCode: 'STANDARD', MonthlyPrice: 0 }).patronLimit, 2);
  assert.equal(entitlement(premium).patronLimit, 5);
  assert.equal(partition(patrons, premium).active.length, 5);
  assert.equal(partition([...patrons, { UserID: 7 }], premium).requiresSelection, true);
});
test('expiry boundary changes only active access; all five records remain available separately', () => {
  const before = partition(patrons, premium, null, new Date('2029-12-31T23:59:59.999Z'));
  const after = partition(patrons, premium, null, new Date('2030-01-01T00:00:00Z'));
  assert.equal(before.active.length, 5);
  assert.equal(after.effectivePlanCode, 'BASIC');
  assert.deepEqual(after.active, []);
  assert.deepEqual(after.previous, patrons);
  assert.equal(after.canAdd, false);
});
test('Family uses the owners chosen two, never the first two; Premium restores the five', () => {
  const family = { PlanCode: 'STANDARD', MonthlyPrice: 0 };
  assert.equal(partition(patrons, family).requiresSelection, true);
  assert.deepEqual(partition(patrons, family).active, []);
  const selected = partition(patrons, family, '[4,6]');
  assert.deepEqual(selected.active.map(p => p.UserID), [4, 6]);
  assert.deepEqual(selected.previous.map(p => p.UserID), [2, 3, 5]);
  assert.equal(selected.canAdd, false);
  assert.deepEqual(partition(patrons, premium, '[4,6]').active, patrons);
});
test('selection rejects duplicates, Self, another family and excess or missing slots', () => {
  const family = { PlanCode: 'STANDARD', MonthlyPrice: 0 };
  for (const ids of [[2,2], [1,2], [2,99], [2,3,4], [2], undefined, ['2',3]])
    assert.throws(() => validateSelection(patrons, family, ids));
  assert.deepEqual(validateSelection(patrons, family, [4,6]), [4,6]);
});
test('missing or invalid paid expiry fails closed and Basic never reactivates saved patrons', () => {
  for (const end of [null, 'invalid', '2020-01-01'])
    assert.deepEqual(partition(patrons, { ...premium, PlanEndDate: end }).active, []);
  assert.deepEqual(partition(patrons, { PlanCode: 'BASIC', MonthlyPrice: 0 }, '[2,3]').active, []);
});
