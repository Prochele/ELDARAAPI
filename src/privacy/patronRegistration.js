const {randomUUID}=require('node:crypto');
const {fail}=require('./domain');
const {expiredPaid}=require('../billing/domain');
const createPatronWithAuthority=async(pool,p,authority)=>{
  const c=await pool.getConnection();
  try{
    await c.beginTransaction();
    const [owners]=await c.query(`SELECT U.MemberGroupID FROM UserMaster U JOIN UserRoleMapping M ON M.UserID=U.UserID AND M.IsActive=1
      JOIN RoleMaster R ON R.RoleID=M.RoleID WHERE U.UserID=? AND U.StatusID=1 AND R.RoleCode='PTA' LIMIT 1`,[p.ptaUserId]);
    if(!owners[0])fail('An active Patron Admin account is required.',403);
    const groupId=owners[0].MemberGroupID;
    const [plans]=await c.query(`SELECT P.PlanCode,P.MaxPTProfiles,P.MonthlyPrice,G.PlanEndDate FROM MemberGroupMaster G
      JOIN PlanMaster P ON P.PlanID=G.PlanID WHERE G.MemberGroupID=? FOR UPDATE`,[groupId]);
    if(!plans[0])fail('Account plan not found.',404);
    if(require('../billing/planChanges').enabled()&&plans[0].PlanCode==='BASIC')fail('A paid family plan is required before adding a family member.',402);
    if(require('../billing/domain').enabled()&&expiredPaid(plans[0].MonthlyPrice,plans[0].PlanEndDate))fail('Renew your paid plan before adding a family member.',402);
    const [count]=await c.query(`SELECT COUNT(*) total FROM UserMaster U JOIN UserRoleMapping M ON M.UserID=U.UserID AND M.IsActive=1
      JOIN RoleMaster R ON R.RoleID=M.RoleID WHERE U.MemberGroupID=? AND U.StatusID=1 AND R.RoleCode='PT'`,[groupId]);
    if(plans[0].MaxPTProfiles!=null&&Number(count[0].total)>=Number(plans[0].MaxPTProfiles))fail('Plan patron limit reached.');
    const [geo]=await c.query('SELECT GeoMappingID FROM GeoMappingDetails WHERE CountryID=? AND ProvinceID=? AND DistrictID=? AND CityID=? AND AreaID=? LIMIT 1',
      [p.countryId,p.provinceId,p.districtId,p.cityId,p.areaId]);
    if(!geo[0])fail('Select a valid address.');
    const [role]=await c.query("SELECT RoleID FROM RoleMaster WHERE RoleCode='PT' LIMIT 1");
    if(!role[0])fail('Patron role is not configured.',503);
    const [user]=await c.query(`INSERT INTO UserMaster(FirstName,LastName,MobileNumber,EmailID,GenderID,DOB,StatusID,GeoMappingID,MemberGroupID,CreatedOn)
      VALUES(?,?,?,?,?,?,1,?,?,UTC_TIMESTAMP())`,[p.firstName,p.lastName,p.mobileNumber,p.emailId||null,p.genderId||null,p.dob||null,geo[0].GeoMappingID,groupId]);
    await c.query('INSERT INTO UserRoleMapping(UserID,RoleID,IsActive,CreatedOn) VALUES(?,?,1,UTC_TIMESTAMP())',[user.insertId,role[0].RoleID]);
    await c.query(`INSERT INTO CareAuthority(AuthorityID,PatronID,RecordedBy,Basis,NoticeVersion,AuthorityVerified,RecordedAt)
      VALUES(?,?,?,?,?,0,UTC_TIMESTAMP(3))`,[randomUUID(),user.insertId,p.ptaUserId,authority.basis,authority.noticeVersion]);
    await c.commit();
    return {IsSuccess:1,PatronUserID:user.insertId,Message:'Patron created; your authority declaration has been recorded. This is not independent verification of legal authority.'};
  }catch(e){await c.rollback();if(e.code==='ER_DUP_ENTRY')fail('An account with these contact details already exists.',409);throw e;}
  finally{c.release();}
};
module.exports={createPatronWithAuthority};
