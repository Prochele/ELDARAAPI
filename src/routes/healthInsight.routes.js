const express=require('express');
const {fail}=require('../utils/careWorkflow');
const createHealthInsightRouter=({service,authenticate})=>{
  const router=express.Router();router.use(authenticate);
  router.use((req,res,next)=>{res.set('Cache-Control','no-store');next();});
  const unavailable=(error,res)=>{
    require('../utils/logger.util').error('Health Insight Summary unavailable',{
      code:typeof error.code==='string'&&/^[A-Z0-9_]{1,50}$/.test(error.code)?error.code:'INTERNAL_ERROR',
    });
    return res.status(503).set('Cache-Control','no-store').json({success:false,message:'Health Insight Summary is temporarily unavailable. Please retry later.'});
  };
  const handle=fn=>async(req,res,next)=>{
    try{
      if(Object.keys(req.query).length)fail('This report does not accept query parameters.');
      res.json({success:true,data:await fn(req)});
    }catch(error){
      if([400,401,403,409].includes(error.status))return res.status(error.status).json({success:false,message:error.message});
      return unavailable(error,res);
    }
  };
  router.get('/people',handle(r=>service.people(r.user)));
  router.get('/people/:id/summary',handle(r=>service.summary(r.user,r.params.id)));
  router.post('/people/:id/export-check',handle(r=>service.exportAccess(r.user,r.params.id,r.body)));
  // Contain auth/DB failures within this feature; older global middleware must
  // not log SQL/session values carried by a driver's raw error message.
  router.use((error,req,res,next)=>unavailable(error,res));
  return router;
};
module.exports={createHealthInsightRouter};
