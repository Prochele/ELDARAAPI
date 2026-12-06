// The route's existing access guard verifies the caller/subject. This additional
// check prevents a retired retained object from receiving a fresh signed link.
const requireVisibleFile=async(db,s3Key,{fileId,medicineId,patronId}={})=>{
  let rows=[];
  if(fileId)[rows]=await db.query('SELECT file_id FROM filestorage WHERE file_id=? AND s3_key=? AND is_deleted=0 AND is_active=1',[fileId,s3Key]);
  else if(medicineId&&patronId)[rows]=await db.query(`SELECT F.file_id FROM filestorage F JOIN MedicineMaster M ON M.FileId=F.file_id
    WHERE M.MedicineId=? AND M.PatronId=? AND F.s3_key=? AND F.is_deleted=0 AND F.is_active=1`,[medicineId,patronId,s3Key]);
  if(!rows.length)throw Object.assign(new Error('This file is no longer available.'),{status:404});
};
module.exports={requireVisibleFile};
