let instance;
const service=()=>instance||(instance=require('./doctorPrescription.service').createDoctorPrescriptionService({
 pool:require('../config/db'),storage:require('./doctorPrescriptionStorage'),
 authorize:async(db,actor,patronId)=>{
  const [users]=await db.query(`SELECT U.UserID,R.RoleCode FROM UserMaster U
   LEFT JOIN UserRoleMapping M ON M.UserID=U.UserID AND M.IsActive=1
   LEFT JOIN RoleMaster R ON R.RoleID=M.RoleID WHERE U.UserID=? AND U.StatusID=1 LIMIT 1`,[actor]);
  if(!users.length)require('../utils/careWorkflow').fail('Your access changed. Please sign in again.',403);
  await require('../middlewares/careAccess.middleware').assertPatronAccess(db,users[0],patronId);
  await require('../billing/access').assertPaidFamilyWrite(db,users[0],patronId);
 },
}));
const startDoctorPrescriptionCleanup=()=>{
 const task=require('node-cron').schedule('*/10 * * * *',()=>service().cleanup().catch(()=>{}),{noOverlap:true,timezone:'Asia/Kolkata'});
 void service().cleanup().catch(()=>{});return task;
};
module.exports={service,startDoctorPrescriptionCleanup};
