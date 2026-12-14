const express=require('express'),multer=require('multer');
const {guard,resource}=require('../middlewares/careAccess.middleware');
const {MAX_IMAGE_BYTES}=require('../services/doctorPrescriptionImage');
const createDoctorPrescriptionRouter=({service,authenticate,personGuard=guard,appointmentResource=resource})=>{
 const router=express.Router();
 const parser=multer({storage:multer.memoryStorage(),limits:{fileSize:MAX_IMAGE_BYTES,files:1,fields:3,parts:5,fieldSize:2048}}).single('file');
 const run=fn=>async(req,res,next)=>{try{res.set('Cache-Control','no-store');res.json({success:true,data:await fn(req)});}catch(e){
  if(e.status)return res.status(e.status).json({success:false,message:e.message});
  return res.status(503).json({success:false,message:'Prescription images are currently unavailable. Please retry.'});
 }};
 const scope=()=>personGuard(appointmentResource('DoctorAppointment','DoctorAppointmentId',r=>r.params.id));
 router.get('/prescription-support',authenticate,run(()=>service.support()));
 router.get('/:id/prescription',authenticate,scope(),run(r=>service.view(r.params.id,r.query.variant,r.query.version)));
 router.put('/:id/feedback-prescription',authenticate,scope(),(req,res,next)=>parser(req,res,error=>{
  if(error)return res.status(error.code==='LIMIT_FILE_SIZE'?413:400).json({success:false,message:'Choose one JPEG or PNG prescription image below 1 MB.'});next();
 }),run(r=>service.save(r.params.id,r.body,r.file,r.user.UserID)));
 return router;
};
module.exports={createDoctorPrescriptionRouter};
