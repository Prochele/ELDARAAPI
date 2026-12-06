const test = require('node:test');
const assert = require('node:assert/strict');
const { signupWithConsent } = require('../src/repositories/signup.repository');

test('consent-based signup uses the paid calendar month and no paid expiry for free accounts', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-01-30T20:00:00Z') });
  try {
    for (const price of [799, 0]) {
      let dates, committed = false, consentInserted = false;
      const c = {
        beginTransaction: async () => {}, rollback: async () => {}, release: () => {},
        commit: async () => { assert.equal(consentInserted, true); committed = true; },
        query: async (sql, args) => {
          if (sql.includes('FROM GeoMappingDetails')) return [[{ GeoMappingID: 1 }]];
          if (sql.includes('FROM PlanMaster')) return [[{ PlanCode: 'PREMIUM', MonthlyPrice: price }]];
          if (sql.includes('FROM RoleMaster')) return [[{ RoleID: 2 }]];
          if (sql.includes('INSERT INTO MemberGroupMaster')) { dates = args.slice(2); return [{ insertId: 8 }]; }
          if (sql.includes('INSERT INTO UserMaster')) return [{ insertId: 7 }];
          if (sql.includes('INSERT INTO PrivacyConsent')) consentInserted = true;
          return [{}];
        },
      };
      const result = await signupWithConsent({ firstName: 'Sample', lastName: 'User', planId: 3,
        legalAcceptance: { acceptedAt: new Date().toISOString(), termsVersion: 'sample', privacyVersion: 'sample', terms: 'hash', privacy: 'hash' } },
        { getConnection: async () => c });
      assert.equal(result.IsSuccess, 1); assert.equal(committed, true);
      assert.equal(dates[0].toISOString(), '2026-01-30T20:00:00.000Z');
      // In India the start is 31 January; February clamps to the last day.
      if (price) assert.equal(dates[1].toISOString(), '2026-02-27T20:00:00.000Z');
      else assert.equal(dates[1], null);
    }
  } finally { t.mock.timers.reset(); }
});
