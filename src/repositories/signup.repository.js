const db = require('../config/db');
const { recordConsent } = require('../privacy/repository');
const { randomUUID } = require('node:crypto');

const findExistingUserByMobileOrEmail = async (mobileNumber, emailId) => {
  const [rows] = await db.query(
    `
    SELECT
      MobileNumber,
      EmailID
    FROM UserMaster
    WHERE MobileNumber = ?
       OR EmailID = ?
    LIMIT 1
    `,
    [mobileNumber, emailId]
  );

  return rows[0] || null;
};

const callSignupProcedure = async (payload) => {
  // The old procedure commits internally. New clients use an explicit transaction
  // so an account cannot be committed without its acceptance evidence.
  if (payload.legalAcceptance) return signupWithConsent(payload);
  const {
    firstName,
    lastName,
    mobileNumber,
    emailId,
    genderId,
    dob,
    countryId,
    provinceId,
    districtId,
    cityId,
    areaId,
    planId,
    createdBy,
  } = payload;

  const [rows] = await db.query(
    `CALL sp_user_signup(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      firstName,
      lastName,
      mobileNumber,
      emailId,
      genderId,
      dob,
      countryId,
      provinceId,
      districtId,
      cityId,
      areaId,
      planId,
      createdBy,
    ]
  );

  return rows[0][0]; // Stored procedure result
};

const signupWithConsent = async (p, pool = db) => {
  const c = await pool.getConnection();
  try {
    await c.beginTransaction();
    const [geo] = await c.query(`SELECT GeoMappingID FROM GeoMappingDetails
      WHERE CountryID=? AND ProvinceID=? AND DistrictID=? AND CityID=? AND AreaID=? LIMIT 1`,
    [p.countryId,p.provinceId,p.districtId,p.cityId,p.areaId]);
    const [plans] = await c.query('SELECT PlanCode,MonthlyPrice FROM PlanMaster WHERE PlanID=? AND IsActive=1',[p.planId]);
    if (!geo[0] || !plans[0]) {
      await c.rollback();
      return {IsSuccess:0,Message:'The selected address or plan is unavailable'};
    }
    const [roles]=await c.query('SELECT RoleID FROM RoleMaster WHERE RoleCode=? LIMIT 1',[plans[0].PlanCode==='CT_PRO'?'CT':'PTA']);
    if(!roles[0])throw Object.assign(new Error('Account role is not configured.'),{status:503});
    const startsAt = new Date();
    const endsAt = Number(plans[0].MonthlyPrice) > 0
      ? require('../billing/domain').addMonth(startsAt) : null;
    const [group] = await c.query(`INSERT INTO MemberGroupMaster
      (GroupName,PlanID,PlanStartDate,PlanEndDate,IsPlanActive,AutoRenewal,IsActive,CreatedBy,CreatedDate)
      VALUES(?,?,?,?,1,0,1,1,UTC_TIMESTAMP())`,
    [`${p.firstName} ${p.lastName} Group`.slice(0,100),p.planId,startsAt,endsAt]);
    const [user] = await c.query(`INSERT INTO UserMaster
      (FirstName,LastName,MobileNumber,EmailID,GenderID,DOB,StatusID,GeoMappingID,MemberGroupID,CreatedOn)
      VALUES(?,?,?,?,?,?,1,?,?,UTC_TIMESTAMP())`,
    [p.firstName,p.lastName,p.mobileNumber,p.emailId,p.genderId||null,p.dob||null,geo[0].GeoMappingID,group.insertId]);
    await c.query('INSERT INTO UserRoleMapping(UserID,RoleID,IsActive,CreatedOn) VALUES(?,?,1,UTC_TIMESTAMP())',
      [user.insertId,roles[0].RoleID]);
    await recordConsent(c,user.insertId,p.legalAcceptance,`signup:${randomUUID()}`);
    await c.commit();
    return {IsSuccess:1,UserID:user.insertId,MemberGroupID:group.insertId};
  } catch(e) { await c.rollback(); throw e; }
  finally { c.release(); }
};

module.exports = {
  signupWithConsent,
  callSignupProcedure,
  findExistingUserByMobileOrEmail,
};
