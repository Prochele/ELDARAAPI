const { randomUUID } = require("node:crypto");
const { fail } = require("./domain");
const { overview, saveSelection } = require("./patronAccess");

// The group lock is shared by registration and plan switches. Concurrent requests
// cannot both consume the final patron slot. Self never consumes a slot.
const createRegisteredPatron = async (pool, p, authority) => {
  const c = await pool.getConnection();
  try {
    // Read the latest committed patron count after acquiring the group lock.
    await c.query("SET TRANSACTION ISOLATION LEVEL READ COMMITTED");
    await c.beginTransaction();
    const [owners] = await c.query(
      `SELECT U.UserID FROM UserMaster U JOIN UserRoleMapping M ON M.UserID=U.UserID AND M.IsActive=1
      JOIN RoleMaster R ON R.RoleID=M.RoleID WHERE U.UserID=? AND U.StatusID=1 AND R.RoleCode='PTA' LIMIT 1`,
      [p.ptaUserId]
    );
    if (!owners[0]) fail("An active Patron Admin account is required.", 403);
    const access = await overview(c, p.ptaUserId, { lock: true });
    if (!access.canAdd)
      fail(
        access.patronLimit === 0
          ? "Your current plan allows Self only. You cannot register patrons."
          : "Your plan patron limit has been reached. Review your active patrons or change plan.",
        409
      );
    const [geo] = await c.query(
      "SELECT GeoMappingID FROM GeoMappingDetails WHERE CountryID=? AND ProvinceID=? AND DistrictID=? AND CityID=? AND AreaID=? LIMIT 1",
      [p.countryId, p.provinceId, p.districtId, p.cityId, p.areaId]
    );
    if (!geo[0]) fail("Select a valid address.");
    const [role] = await c.query(
      "SELECT RoleID FROM RoleMaster WHERE RoleCode='PT' LIMIT 1"
    );
    if (!role[0]) fail("Patron role is not configured.", 503);
    const [user] = await c.query(
      `INSERT INTO UserMaster(FirstName,LastName,MobileNumber,EmailID,GenderID,DOB,StatusID,GeoMappingID,MemberGroupID,CreatedOn)
      VALUES(?,?,?,?,?,?,1,?,?,UTC_TIMESTAMP())`,
      [
        p.firstName,
        p.lastName,
        p.mobileNumber,
        p.emailId || null,
        p.genderId || null,
        p.dob || null,
        geo[0].GeoMappingID,
        access.plan.MemberGroupID,
      ]
    );
    await c.query(
      "INSERT INTO UserRoleMapping(UserID,RoleID,IsActive,CreatedOn) VALUES(?,?,1,UTC_TIMESTAMP())",
      [user.insertId, role[0].RoleID]
    );
    if (access.effectivePlanCode === "STANDARD")
      await saveSelection(c, access.plan.MemberGroupID, [
        ...access.active.map((x) => Number(x.UserID)),
        Number(user.insertId),
      ]);
    if (authority)
      await c.query(
        `INSERT INTO CareAuthority(AuthorityID,PatronID,RecordedBy,Basis,NoticeVersion,AuthorityVerified,RecordedAt)
      VALUES(?,?,?,?,?,0,UTC_TIMESTAMP(3))`,
        [
          randomUUID(),
          user.insertId,
          p.ptaUserId,
          authority.basis,
          authority.noticeVersion,
        ]
      );
    await c.commit();
    return {
      IsSuccess: 1,
      PatronUserID: user.insertId,
      Message: authority
        ? "Patron created; your authority declaration has been recorded. This is not independent verification of legal authority."
        : "Patron created successfully",
    };
  } catch (error) {
    await c.rollback();
    if (error.code === "ER_DUP_ENTRY")
      fail("An account with these contact details already exists.", 409);
    throw error;
  } finally {
    c.release();
  }
};
module.exports = { createRegisteredPatron };
