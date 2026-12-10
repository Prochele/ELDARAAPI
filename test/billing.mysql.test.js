const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { randomUUID } = require("node:crypto");
const { createBillingRepository } = require("../src/billing/repository");
const { createBillingWorker } = require("../src/billing/worker");
const socket = process.env.BILLING_TEST_SOCKET;
const suite = socket ? test : test.skip;
suite("billing migration and transactions on disposable MySQL", async (t) => {
  assert.equal(
    socket,
    "/private/tmp/eldara-billing-test.sock",
    "Only the isolated test socket is permitted"
  );
  const mysql = require("mysql2/promise");
  const database = `eldara_billing_test_${process.pid}`;
  const admin = await mysql.createConnection({
    socketPath: socket,
    user: "root",
    multipleStatements: true,
  });
  await admin.query(`CREATE DATABASE ${database}`);
  const pool = mysql.createPool({
    socketPath: socket,
    user: "root",
    database,
    multipleStatements: true,
    connectionLimit: 8,
    timezone: "Z",
  });
  const r = createBillingRepository(pool);
  try {
    await pool.query(`
      CREATE TABLE PlanMaster(PlanID INT PRIMARY KEY,PlanCode VARCHAR(50),PlanName VARCHAR(100),MonthlyPrice DECIMAL(10,2),IsActive BIT DEFAULT 1);
      CREATE TABLE MemberGroupMaster(MemberGroupID BIGINT AUTO_INCREMENT PRIMARY KEY,GroupName VARCHAR(100),PlanID INT,PlanStartDate DATETIME,PlanEndDate DATETIME,IsPlanActive BIT,AutoRenewal BIT,IsActive BIT,CreatedBy BIGINT,CreatedDate DATETIME,UpdatedBy BIGINT,UpdatedDate DATETIME);
      CREATE TABLE UserMaster(UserID BIGINT AUTO_INCREMENT PRIMARY KEY,FirstName VARCHAR(100),LastName VARCHAR(100),MobileNumber VARCHAR(15) UNIQUE,EmailID VARCHAR(150) UNIQUE,GenderID INT,DOB DATE,StatusID INT,GeoMappingID INT,MemberGroupID BIGINT,CreatedOn DATETIME);
      CREATE TABLE UserRoleMapping(UserID BIGINT,RoleID INT,IsActive BIT,CreatedOn DATETIME);
      CREATE TABLE RoleMaster(RoleID INT PRIMARY KEY,RoleCode VARCHAR(20));
      INSERT INTO RoleMaster VALUES(2,'PTA'),(3,'CT');
      CREATE TABLE CountryMaster(CountryID INT PRIMARY KEY,CountryCode VARCHAR(10));
      CREATE TABLE ProvinceMaster(ProvinceID INT PRIMARY KEY,ProvinceName VARCHAR(100));
      CREATE TABLE GeoMappingDetails(GeoMappingID INT PRIMARY KEY,CountryID INT,ProvinceID INT,DistrictID INT,CityID INT,AreaID INT);
      INSERT INTO PlanMaster VALUES(1,'BASIC','Basic',0,1),(3,'PREMIUM','Premium',799,1);
      INSERT INTO CountryMaster VALUES(1,'IN'); INSERT INTO ProvinceMaster VALUES(1,'Tamil Nadu');
      INSERT INTO GeoMappingDetails VALUES(1,1,1,1,1,1);
      INSERT INTO MemberGroupMaster(MemberGroupID,GroupName,PlanID,PlanStartDate,PlanEndDate,IsPlanActive,AutoRenewal,IsActive) VALUES(1,'Test',3,'2026-12-01','2027-12-01',1,0,1);
      INSERT INTO UserMaster(UserID,FirstName,LastName,MobileNumber,EmailID,StatusID,GeoMappingID,MemberGroupID) VALUES(1,'Test','Account','9000000000','test@example.invalid',1,1,1);
      INSERT INTO UserRoleMapping VALUES(1,2,1,UTC_TIMESTAMP());
    `);
    const migration = fs.readFileSync(
      require("node:path").resolve(
        __dirname,
        "../../ELDARADB/MIGRATIONS/2026-12-03-india-billing.sql"
      ),
      "utf8"
    );
    await pool.query(migration);
    const gstMigration = fs.readFileSync(require('node:path').resolve(__dirname, '../../ELDARADB/MIGRATIONS/2026-12-10-gst-pricing.sql'), 'utf8');
    await pool.query(gstMigration); await pool.query(gstMigration);
    await pool.query(migration);
    const create = async (overrides = {}) => {
      const id = randomUUID();
      return r.createIntent({
        id,
        secret: "secret",
        accountId: "account1",
        userId: 1,
        groupId: 1,
        plan: { PlanID: 3, PlanCode: "PREMIUM" },
        product: { productId: "premium", basePlanId: "monthly" },
        amount: 79900,
        ...overrides,
      });
    };
    const receipt = (token) => ({
      provider: "PLAY",
      token,
      orderId: `order-${token}`,
      paidAt: new Date("2026-12-03T00:00:00Z"),
      playExpiry: new Date("2027-01-03T00:00:00Z"),
    });
    await t.test(
      "checkout preparation shares its lock connection without exhausting the pool",
      async () => {
        const i = await create();
        const results = await Promise.all(
          Array.from({ length: 12 }, () =>
            r.withLock(i.IntentID, async () => r.getIntent(i.IntentID))
          )
        );
        assert.equal((await r.getAccount(1)).RoleCode, "PTA");
        assert.equal(results.length, 12);
        assert.ok(results.every((row) => row.IntentID === i.IntentID));
      }
    );
    await t.test(
      "duplicate callbacks are atomic and preserve previously granted year",
      async () => {
        const i = await create();
        await Promise.all([
          r.apply(i.IntentID, receipt("one")),
          r.apply(i.IntentID, receipt("one")),
        ]);
        assert.equal(
          (await r.one("SELECT COUNT(*) n FROM BillingPurchase")).n,
          1
        );
        const m = await r.one(
          "SELECT * FROM MemberGroupMaster WHERE MemberGroupID=1"
        );
        assert.equal(m.PlanEndDate.toISOString(), "2028-01-01T00:00:00.000Z");
        const second = await create();
        await assert.rejects(
          r.apply(second.IntentID, receipt("one")),
          /already applied/
        );
        assert.equal(
          (
            await r.one("SELECT * FROM MemberGroupMaster WHERE MemberGroupID=1")
          ).PlanEndDate.toISOString(),
          m.PlanEndDate.toISOString()
        );
      }
    );
    await t.test(
      "two different payments serialize their month extensions",
      async () => {
        const a = await create(),
          b = await create();
        await Promise.all([
          r.apply(a.IntentID, receipt("two")),
          r.apply(b.IntentID, receipt("three")),
        ]);
        assert.equal(
          (
            await r.one("SELECT * FROM MemberGroupMaster WHERE MemberGroupID=1")
          ).PlanEndDate.toISOString(),
          "2028-03-01T00:00:00.000Z"
        );
      }
    );
    await t.test(
      "refund preserves legacy access and user records",
      async () => {
        const p = await r.one(
          "SELECT * FROM BillingPurchase WHERE ReceiptToken='two'"
        );
        await r.revoke(p);
        await r.revoke(p);
        assert.equal(
          (
            await r.one("SELECT * FROM MemberGroupMaster WHERE MemberGroupID=1")
          ).PlanEndDate.toISOString(),
          "2028-02-01T00:00:00.000Z"
        );
        assert.equal((await r.one("SELECT COUNT(*) n FROM UserMaster")).n, 1);
      }
    );
    await t.test(
      "paid signup creates one account and one monthly grant",
      async () => {
        const i = await create({
          userId: null,
          groupId: null,
          accountId: "new-account",
          signup: {
            firstName: "New",
            lastName: "User",
            mobileNumber: "9000000001",
            emailId: "new@example.invalid",
            countryId: 1,
            provinceId: 1,
            districtId: 1,
            cityId: 1,
            areaId: 1,
          },
        });
        await r.apply(i.IntentID, receipt("signup"));
        const u = await r.one(
          "SELECT * FROM UserMaster WHERE EmailID='new@example.invalid'"
        );
        const m = await r.one(
          "SELECT * FROM MemberGroupMaster WHERE MemberGroupID=?",
          [u.MemberGroupID]
        );
        assert.equal(m.PlanEndDate.toISOString(), "2027-01-03T00:00:00.000Z");
        assert.equal((await r.getIntent(i.IntentID)).SignupJSON, null);
      }
    );
    await t.test(
      "invalid signup rolls back without a payment grant",
      async () => {
        const i = await create({
          userId: null,
          groupId: null,
          signup: {
            firstName: "Bad",
            lastName: "Geo",
            mobileNumber: "9000000002",
            emailId: "bad@example.invalid",
            countryId: 999,
            provinceId: 1,
            districtId: 1,
            cityId: 1,
            areaId: 1,
          },
        });
        await assert.rejects(r.apply(i.IntentID, receipt("bad")));
        assert.equal(await r.applied(i.IntentID), undefined);
        assert.equal(
          await r.one(
            "SELECT * FROM UserMaster WHERE EmailID='bad@example.invalid'"
          ),
          undefined
        );
      }
    );
    await t.test(
      "reminder is claimed once per expiry even across simultaneous workers",
      async () => {
        await r.query(
          "UPDATE MemberGroupMaster SET PlanEndDate=DATE_ADD(UTC_TIMESTAMP(),INTERVAL 2 DAY) WHERE MemberGroupID=1"
        );
        let sent = 0;
        const worker = createBillingWorker({
          repository: r,
          google: {},
          service: {},
          sendReminder: async () => {
            sent++;
            return { MessageId: "mock" };
          },
        });
        await Promise.all([worker.reminders(), worker.reminders()]);
        await worker.reminders();
        assert.equal(sent, 1);
        await r.query(
          "UPDATE MemberGroupMaster SET PlanEndDate=DATE_ADD(PlanEndDate,INTERVAL 1 HOUR) WHERE MemberGroupID=1"
        );
        await worker.reminders();
        assert.equal(sent, 2);
      }
    );
    await t.test(
      "Razorpay invoice is sent once after settlement despite concurrent workers",
      async () => {
        const i = await create();
        await r.apply(i.IntentID, {
          ...receipt("razorpay-invoice"),
          provider: "RAZORPAY",
          orderId: "order-invoice",
          externalBody: {},
          initialExternalId: i.IntentID,
        });
        let sent = 0;
        const worker = createBillingWorker({
          repository: r,
          google: {},
          service: {},
          sendInvoice: async (invoice) => {
            sent++;
            assert.equal(invoice.orderId, "order-invoice");
            assert.equal(invoice.currency, "INR");
          },
        });
        await Promise.all([worker.invoices(), worker.invoices()]);
        await worker.invoices();
        assert.equal(sent, 1);
      }
    );
    await t.test('GST snapshots survive settlement and migration reruns; invoice numbers are consecutive and idempotent', async () => {
      const pricing = require('../src/billing/pricing');
      const quote = pricing.snapshot(pricing.quote(799), { CountryCode: 'IN', ProvinceName: 'Tamil Nadu' }, { BILLING_SERVICE_SAC: '999999' });
      const i = await create({ amount: 94282, pricing: quote });
      await r.apply(i.IntentID, { ...receipt('gst-snapshot'), provider: 'RAZORPAY', orderId: 'gst-order' });
      const purchase = await r.one('SELECT * FROM BillingPurchase WHERE IntentID=?', [i.IntentID]);
      assert.equal(purchase.AmountPaise, 94282);
      assert.equal(pricing.validate(purchase.PricingJSON).basePaise, 79900);
      await pool.query(gstMigration);
      assert.equal(pricing.validate((await r.getIntent(i.IntentID)).PricingJSON).taxPaise, 14382);
      const old = await r.one('SELECT * FROM BillingPurchase WHERE PricingJSON IS NULL LIMIT 1');
      assert.equal(old.AmountPaise, 79900);
      assert.equal(pricing.amounts(old).taxPaise, 0);
      const numbers = await Promise.all(Array.from({ length: 10 }, (_, j) => r.issueInvoiceNumber(`synthetic:${j}`, '2026-12-10T00:00:00Z')));
      assert.equal(new Set(numbers).size, 10);
      assert.deepEqual([...numbers].sort(), Array.from({ length: 10 }, (_, j) => `E2627-${String(j+1).padStart(9, '0')}`));
      assert.equal(await r.issueInvoiceNumber('synthetic:0', '2026-12-10T00:00:00Z'), numbers[0]);
      const same = await Promise.all(Array.from({ length: 5 }, () => r.issueInvoiceNumber('synthetic:same', '2026-12-10T00:00:00Z')));
      assert.equal(new Set(same).size, 1); assert.equal(same[0], 'E2627-000000011');
      assert.equal(await r.issueInvoiceNumber('synthetic:april', '2027-03-31T18:30:00Z'), 'E2728-000000001');
    });
  } finally {
    await pool.end();
    await admin.query(`DROP DATABASE ${database}`);
    await admin.end();
  }
});
