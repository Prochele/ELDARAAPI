const { randomUUID }=require('node:crypto');
const { POLICY_VERSION,fail }=require('../privacy/domain');
const enabled=()=>process.env.PLAN_CONTROLS_ENABLED==='true';
const sameDate=(a,b)=>a==null&&b==null || a!=null&&b!=null&&new Date(a).getTime()===new Date(b).getTime();

const changeToFree=async(pool,userId,planId,confirmation)=>{
  const c=await pool.getConnection();
  try{
    await c.beginTransaction();
    const [users]=await c.query(`SELECT U.MemberGroupID,R.RoleCode FROM UserMaster U
      JOIN UserRoleMapping M ON M.UserID=U.UserID AND M.IsActive=1
      JOIN RoleMaster R ON R.RoleID=M.RoleID WHERE U.UserID=? AND U.StatusID=1 LIMIT 1`,[userId]);
    const user=users[0];
    if(!user||!['PTA','CT'].includes(user.RoleCode)) fail('Only the appropriate account owner can change this plan.',403);
    const [groups]=await c.query(`SELECT G.PlanID,G.PlanEndDate,P.PlanCode,P.MonthlyPrice FROM MemberGroupMaster G
      JOIN PlanMaster P ON P.PlanID=G.PlanID WHERE G.MemberGroupID=? FOR UPDATE`,[user.MemberGroupID]);
    const current=groups[0];
    const [plans]=await c.query('SELECT PlanID,MonthlyPrice,PlanCode FROM PlanMaster WHERE PlanID=? AND IsActive=1',[planId]);
    const target=plans[0];
    if(!current||!target||Number(target.MonthlyPrice)!==0) fail('Select an available free plan.');
    if(user.RoleCode!==(target.PlanCode==='CT_PRO'?'CT':'PTA')) fail('This plan is not available for your account role.',403);
    if(Number(current.PlanID)===Number(planId)) fail('Your account already uses this plan.',409);
    if(Number(current.MonthlyPrice)>0){
      if(!confirmation||confirmation.noticeVersion!==POLICY_VERSION) fail('Update ELDARA and confirm the current paid-to-free warning before changing your plan.',409);
      if(confirmation.planCode!==current.PlanCode||!sameDate(confirmation.planEndDate,current.PlanEndDate))
        fail('Your plan or expiry changed. Refresh and read the warning again before switching.',409);
    }
    // Serialise changes with verified purchases on MemberGroupMaster. Old grants
    // stay in the financial ledger but may not reappear during later refund work.
    if(Number(current.MonthlyPrice)>0){
      await c.query(`INSERT INTO BillingAccessReset(MemberGroupID,ResetAt,PreviousPlanID,PreviousEndDate,ChangedBy)
        VALUES(?,UTC_TIMESTAMP(3),?,?,?) ON DUPLICATE KEY UPDATE ResetAt=UTC_TIMESTAMP(3),
        PreviousPlanID=VALUES(PreviousPlanID),PreviousEndDate=VALUES(PreviousEndDate),ChangedBy=VALUES(ChangedBy)`,
      [user.MemberGroupID,current.PlanID,current.PlanEndDate,userId]);
      await c.query('UPDATE BillingAccount SET BaselineEndDate=NULL,BaselinePlanID=? WHERE MemberGroupID=?',[planId,user.MemberGroupID]);
    }
    await c.query(`UPDATE MemberGroupMaster SET PlanID=?,PlanStartDate=UTC_TIMESTAMP(),PlanEndDate=NULL,
      AutoRenewal=0,IsPlanActive=1,UpdatedBy=?,UpdatedDate=UTC_TIMESTAMP() WHERE MemberGroupID=?`,[planId,userId,user.MemberGroupID]);
    await c.query(`INSERT INTO PlanChangeEvent(EventID,UserID,MemberGroupID,PreviousPlanID,NewPlanID,PreviousEndDate,NoticeVersion,ChangedAt)
      VALUES(?,?,?,?,?,?,?,UTC_TIMESTAMP(3))`,[randomUUID(),userId,user.MemberGroupID,current.PlanID,planId,current.PlanEndDate,POLICY_VERSION]);
    await c.commit();
    return {IsSuccess:1,Message:'Your account now uses the free plan. Existing records were not deleted. No refund was initiated.',MemberGroupID:user.MemberGroupID,PlanID:planId};
  }catch(e){await c.rollback();throw e;}finally{c.release();}
};
module.exports={enabled,changeToFree,sameDate};
