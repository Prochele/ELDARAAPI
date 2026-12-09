const test = require('node:test');
const assert = require('node:assert/strict');
const { assertPaidFamilyWrite } = require('../src/billing/access');
const poolFor = plan => ({ query: async sql => {
  if (sql.includes('SELECT U.MemberGroupID')) return [[{ MemberGroupID: 10, ...plan }]];
  if (sql.includes('SELECT U.UserID,U.FirstName')) return [[{ UserID: 2 }]];
  if (sql.includes('SELECT PatronIDs')) return [[]];
  throw Error('Unexpected fixture query');
}});
test('expired paid and Basic accounts preserve Self but reject family changes; free Family remains writable', async () => {
  const user = { UserID: 1, RoleCode: 'PTA' };
  for (const plan of [{PlanCode:'PREMIUM', MonthlyPrice:799, PlanEndDate:'2020-01-01'}, {PlanCode:'BASIC',MonthlyPrice:0}]) {
    const pool = poolFor(plan);
    await assertPaidFamilyWrite(pool,user,1);
    await assert.rejects(assertPaidFamilyWrite(pool,user,2),e=>e.status===402);
  }
  await assertPaidFamilyWrite(poolFor({PlanCode:'STANDARD',MonthlyPrice:0}),user,2);
});
